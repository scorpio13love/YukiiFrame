/** Opt-in GPU workflow. Run a shared LCM still once and relight it twice. */
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const {writeFile}=require('node:fs/promises');
const baseURL=process.env.YUKII_URL;

(async()=>{
  assert.ok(baseURL&&process.env.YUKII_FILM_BUNDLE,'Use tools/test_browser.py --board with an isolated library');
  const browser=await chromium.launch({channel:'chrome',headless:true});
  const background=process.env.YUKII_BACKGROUND==='1';
  let page=await browser.newPage({baseURL,viewport:{width:1760,height:1000}});
  page.setDefaultTimeout(15000);
  const errors=[],requests=[];
  page.on('pageerror',error=>errors.push(error.message));
  page.on('request',r=>{
    if(r.method()==='POST' && /^\/api\/jobs(?:\/(?:batch|sequence))?$/.test(new URL(r.url()).pathname))
      requests.push(r);
  });
  async function capture(name){
    if(process.env.YUKII_CAPTURE)await page.screenshot({path:'.local/'+name+'.png'});
  }
  try{
    await page.goto('/',{waitUntil:'networkidle'});
    const inventory=await (await page.request.get('/api/models')).json();
    const model=inventory.models.find(m=>m.ready&&/LCM_Dreamshaper/i.test(m.name));
    assert.ok(model,'A ready local LCM_Dreamshaper pipeline is required');
    await page.click('#projects');
    await page.locator('#panel').getByText('分镜模板',{exact:true}).click();
    const choices=page.locator('.node.gen [data-ui=model]');
    await choices.nth(2).waitFor();
    // Run a new instance of the whole graph in a separate project. Model IDs
    // and project-local result versions must never be needed by a template.
    await page.click('#fit');
    await page.keyboard.press('Control+a');
    await page.click('#selection .save-template');
    await page.fill('.tpl-name','湖畔 · 双镜头分支');
    await page.check('.tpl-prompts');
    await page.click('.tpl-submit');
    await page.waitForSelector('.tpl-insert:enabled');
    await page.click('.tpl-close');
    await page.click('#projects');
    await page.locator('#panel').getByText('空白项目',{exact:true}).click();
    await page.waitForSelector('#empty:visible');
    await page.click('#templates');
    await page.waitForSelector('.tp-prompt');
    await capture('template');
    await page.click('.tpl-insert');
    assert.equal(await page.locator('.node.selected').count(),9);
    assert.equal(await page.locator('#groups [data-group]').count(),1);
    for(const choice of await choices.all()){
      if(await choice.inputValue()!==model.id)await choice.selectOption(model.id);
    }
    await page.fill('#title','湖畔木屋 · 晨与暮');
    await page.click('#saved');
    await page.waitForFunction(()=>document.getElementById('saved').textContent==='本机已保存');
    const id=new URL(page.url()).searchParams.get('project');
    const project='/api/projects/'+id;
    const {document:doc}=await (await page.request.get(project)).json();
    const prompts=doc.nodes.filter(n=>n.type==='text').map(n=>n.prompt);
    assert.match(prompts[1],/dawn/);
    assert.match(prompts[2],/twilight/);
    const generators=doc.nodes.filter(n=>n.type==='gen').map(n=>n.id);
    const [,morning,evening]=generators;
    const results=doc.nodes.filter(n=>n.type==='result').slice(1).map(n=>n.id);
    const card=id=>page.locator('.node[id="'+id+'"]');
    let dialog=page.locator('#runPlan[open]');
    const ids=selector=>dialog.locator(selector).evaluateAll(nodes=>nodes.map(n=>n.dataset.id));
    async function save(){
      await page.click('#saved');
      await page.waitForFunction(()=>document.getElementById('saved').textContent==='本机已保存');
      assert.equal(new URL(page.url()).searchParams.get('project'),id);
      return (await page.request.get(project)).json();
    }
    await page.reload({waitUntil:'networkidle'});
    await page.click('#fit');
    await card(evening).locator('h2').click();
    await card(morning).locator('h2').click({modifiers:['Shift']});
    await page.click('#selection .run-selection');
    await dialog.waitFor();
    assert.deepEqual(await ids('.rp-target'),[evening,morning]);
    await dialog.locator('.rp-target').last().locator('.rp-up').click();
    assert.deepEqual(await ids('.rp-target'),[morning,evening]);
    assert.deepEqual(await ids('.rp-step[data-run=true]'),generators,'one shared ancestor, then both shots');
    assert.deepEqual(await ids('.rp-step[data-target=false]'),[generators[0]]);
    await capture('board-plan');
    let jobs;
    if(background){
      ({page,jobs}=await require('./collect.cjs')(browser,page,errors,420000));
      dialog=page.locator('#runPlan[open]');
    }else{
      await dialog.locator('.rp-start').click();
      await page.locator('#branchProgress').waitFor();
      await page.locator('#branchProgress').waitFor({state:'hidden',timeout:420000});
      assert.equal(requests.length,3,await page.textContent('#notice'));
      jobs=await Promise.all(requests.map(async request=>{
        const {id}=await (await request.response()).json();
        const job=await (await page.request.get('/api/jobs/'+id)).json();
        assert.equal(job.status,'done',job.error);
        return job;
      }));
      assert.equal(requests[1].postDataJSON().image,requests[2].postDataJSON().image);
    }
    assert.deepEqual(jobs.map(j=>j.mode),['txt2img','img2img','img2img']);
    const generated=(await save()).document;
    assert.deepEqual(generated.pending,{});
    const takes=generators.map((key,i)=>{
      const versions=generated.nodes.find(n=>n.id===key).versions;
      assert.equal(versions.length,1);
      const params={model_id:model.id,prompt:prompts[i],seed:[8251,3682,9137][i],steps:7,width:768,height:512};
      if(i)params.strength=.6;
      const job=jobs[i];
      for(const [key,value] of Object.entries(params))assert.equal(job[key],value,key);
      if(i)params.url=jobs[0].image_url;
      assert.deepEqual(versions[0].params,params);
      assert.equal(versions[0].id,job.id);
      assert.equal(versions[0].url,job.image_url);
      return versions[0].url;
    });
    const files=await Promise.all(takes.map(async url=>(await page.request.get(url)).body()));
    assert.ok(files.every(b=>b.length>50000&&b.readUInt32BE(16)===768&&b.readUInt32BE(20)===512));
    assert.ok(!files[1].equals(files[2]),'morning and evening should render differently');
    await page.click('#selection .run-selection');
    await dialog.waitFor();
    assert.equal(await dialog.locator('.rp-step[data-run=false]').count(),3);
    assert.ok(await dialog.locator('.rp-start').isDisabled());
    await dialog.locator('.rp-cancel').click();
    if(!background)await page.click('#selection .select-results');
    for(const [i,result] of results.entries())assert.equal(await card(result).getAttribute('data-cut-order'),String(i+1));
    await page.click('#selection .roughcut');
    await page.fill('#roughcut .rc-duration','2');
    await page.selectOption('#roughcut .rc-fit','cover');
    await page.click('#roughcut .rc-submit');
    await page.waitForFunction(()=>document.querySelector('#clipCount').textContent==='2');
    await page.click('[data-action=export]');
    await page.waitForSelector('.tl-download:visible',{timeout:90000});
    const movie=await page.getAttribute('.tl-download','href');
    const final=await save(), sequence=final.document.timeline;
    assert.deepEqual([sequence.width,sequence.height,sequence.fps],[1280,720,24]);
    assert.deepEqual(sequence.audio,[]);
    assert.deepEqual(sequence.clips.map(c=>[c.url,c.duration,c.fit]),takes.slice(1).map(url=>[url,2,'cover']));
    assert.equal(final.document.exports[0].url,movie);
    assert.deepEqual(final.document.exports[0].sequence,sequence);
    assert.ok((await (await page.request.get(movie)).body()).includes(Buffer.from('avc1')));
    const response=await page.request.get(project+'/bundle?version='+final.version);
    assert.equal(response.status(),200);
    const bundle=await response.body();
    assert.equal(bundle.readUInt32LE(0),0x04034b50);
    assert.ok(bundle.length>50000);
    await page.reload({waitUntil:'networkidle'});
    assert.equal(await page.textContent('#clipCount'),'2');
    await page.click('#cut');
    await page.click('#fit');
    await page.locator('.tl-visual .tl-clip').last().click();
    await page.waitForFunction(()=>[...document.querySelectorAll('.node.result img')].filter(img=>img.naturalWidth===768).length===3);
    await capture('board');
    const reopened=(await save()).document;
    assert.deepEqual(reopened.timeline,sequence);
    assert.deepEqual(reopened.nodes.filter(n=>n.type==='gen').map(n=>n.versions.map(v=>v.id)),jobs.map(j=>[j.id]));
    assert.equal((await (await page.request.get('/api/jobs')).json()).jobs.length,3,'no extra inference');
    await page.click('#gpu');
    const release=page.waitForResponse(r=>r.url().endsWith('/api/unload'));
    await page.click('#unload');
    assert.ok((await release).ok());
    assert.deepEqual(errors,[]);
    await writeFile(process.env.YUKII_FILM_BUNDLE,bundle,{flag:'wx'});
    console.log('Board',movie,'Project',id,'Jobs',jobs.map(j=>j.id));
  }catch(error){
    console.error('Notice',await page.locator('#notice').textContent({timeout:1000}).catch(()=>''),errors);
    if(!page.isClosed())await capture('board-error');
    throw error;
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
