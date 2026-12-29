/** Opt-in GPU workflow. Use python tools/test_browser.py --story [--revise | --fork]. */
const assert=require('node:assert/strict');
const {writeFile}=require('node:fs/promises');
const {join}=require('node:path');
const {chromium}=require('playwright');

(async()=>{
  const {YUKII_URL:baseURL,YUKII_FILM_BUNDLE:bundle}=process.env;
  assert.ok(bundle&&/^http:\/\/127\.0\.0\.1:\d+$/.test(baseURL)&&new URL(baseURL).port!=='7821');
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
    const page=await browser.newPage({baseURL,viewport:{width:1740,height:1030}});
    const capture=async name=>{
      if(process.env.YUKII_CAPTURE)await page.screenshot({path:'.local/story-'+name+'.png'});
    };
    page.setDefaultTimeout(15000);
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.goto('/',{waitUntil:'networkidle'});
    await page.click('#projects');
    await page.locator('#panel').getByText('空白项目',{exact:true}).click();
    await page.waitForSelector('#empty:visible');
    await page.fill('#title','暮色航标 · 脚本分镜');
    await page.waitForFunction(async()=>{
      const {models}=await (await fetch('/api/models')).json();
      return !models.some(m=>m.checking);
    },null,{timeout:60000,polling:1000});
    const {models}=await (await page.request.get('/api/models')).json();
    const image=models.find(m=>m.ready&&/LCM_Dreamshaper/i.test(m.name));
    const video=models.find(m=>m.ready&&m.capability==='video');
    assert.ok(image&&video,'Expected local LCM DreamShaper and SVD pipelines');
    await page.click('#story');
    await page.setInputFiles('.sb-file',join(__dirname,'..','examples','harbor.srt'));
    await page.check('.sb-write');
    await page.fill('.sb-name','暮色航标');
    await page.fill('.sb-seed','2351');
    await page.fill('.sb-lines',[
      'a weathered wooden pier leading into the Atlantic, waves and an amber sunset, wide cinematic view',
      'a single white lighthouse with a bright beacon above rocky cliffs at twilight, dark blue sea'
    ].join('\n'));
    await page.fill('.sb-style','coastal Maine, cinematic watercolor illustration, textured paper, warm lights, indigo shadows');
    await page.check('.sb-video');
    await page.click('.sb-apply');
    const choices=page.locator('.node.gen [data-ui=model]');
    assert.equal(await choices.count(),4);
    for(let i=0;i<4;i++){
      const id=(i%2?video:image).id;
      if(await choices.nth(i).inputValue()!==id)await choices.nth(i).selectOption(id);
    }
    async function save(){
      await page.click('#saved');
      await page.waitForFunction(()=>document.getElementById('saved').textContent==='本机已保存');
      const id=new URL(page.url()).searchParams.get('project');
      assert.ok(id);
      return (await page.request.get('/api/projects/'+id)).json();
    }
    const doc=(await save()).document;
    assert.equal(doc.nodes.length,10);
    assert.equal(doc.edges.length,8);
    assert.deepEqual(doc.timeline.captions.map(c=>c.text),['潮水漫过了旧码头。','海角的灯，一盏盏亮了。']);
    assert.deepEqual((await (await page.request.get('/api/jobs')).json()).jobs,[]);
    await page.click('#selection .run-selection');
    assert.equal(await page.locator('#runPlan .rp-step[data-run=true]').count(),4);
    await page.click('#runPlan .rp-start');
    await page.waitForSelector('#branchProgress');
    await page.locator('#branchProgress').waitFor({state:'hidden',timeout:750000});
    const result=(await save()).document;
    assert.deepEqual(result.nodes.filter(n=>n.type==='gen').map(n=>n.versions.length),
      [1,1,1,1],await page.textContent('#notice'));
    assert.deepEqual(result.pending,{});
    await page.locator('#groups [data-group]').click({button:'right'});
    await page.locator('#menu').getByText('仅用末端结果粗剪',{exact:true}).click();
    assert.equal(await page.locator('.rc-item').count(),2);
    await page.check('.rc-motion-fit');
    await page.selectOption('.rc-transition','dissolve');
    await page.waitForSelector('.rc-motion-preview:enabled');
    await capture('rough');
    await page.click('.rc-motion-preview');
    const player=page.locator('#retimePlayer[open]');
    await player.waitFor();
    assert.ok(await player.locator('.rp-versions').isHidden());
    await player.locator('.rp-jump').selectOption('53');
    assert.equal(await player.locator('.rp-index').textContent(),'54 / 102 帧');
    await page.waitForFunction(()=>{
      const shots=[...document.querySelectorAll('#retimePlayer .tl-picture video:not([hidden])')];
      return shots.length===2&&shots.every(v=>v.readyState>=2&&v.clientWidth>0&&!v.seeking);
    });
    await capture('preview');
    await player.locator('.rp-close').click();
    assert.ok(await page.locator('#timeline').isHidden());
    await page.click('.rc-submit');
    await page.locator('#roughcut').waitFor({state:'hidden'});
    await page.click('#undo');
    assert.deepEqual((await save()).document.timeline,doc.timeline);
    await page.click('#redo');
    await page.locator('.tl-caption').nth(1).click();
    assert.equal(await page.textContent('.tl-counter'),'54 / 102 帧');
    await capture('edit');
    await page.click('#timeline [data-action=export]');
    await page.waitForSelector('.tl-download:visible',{timeout:60000});
    const project=await save();
    const seq=project.document.timeline;
    assert.deepEqual(seq.captions,doc.timeline.captions);
    assert.deepEqual(seq.clips.map(clip=>clip.kind),['video','video']);
    assert.deepEqual(seq.clips[1].transition,{type:'dissolve',duration:.5});
    assert.equal(Math.round((seq.clips[0].duration-.25)*24),53);
    const zip=await page.request.get('/api/projects/'+project.id+'/bundle?version='+project.version);
    assert.ok(zip.ok());
    await writeFile(bundle,await zip.body());
    if(process.env.YUKII_REVISION_BUNDLE){
      const fork=process.env.YUKII_FORK==='1';
      await page.click('#fit');
      await page.locator('#groups [data-group]').click({button:'right'});
      await page.locator('#menu').getByText('批量改稿',{exact:true}).click();
      const rewrite=page.locator('#rewriteDialog[open]');
      const drafts=rewrite.locator('.rw-prompt');
      assert.equal(await drafts.count(),2);
      const night='a red lighthouse glowing against the northern lights, green aurora and a dark starry sky, '+
        'cinematic watercolor illustration, textured paper, indigo shadows';
      await drafts.nth(1).fill(night);
      if(fork){
        await rewrite.locator('.rw-fork').check();
        await rewrite.locator('.rw-name').fill('极光海岸');
      }
      assert.equal(await rewrite.evaluate(el=>getComputedStyle(el).display),'grid');
      const pictures=rewrite.locator('.rw-row img');
      assert.equal(await pictures.count(),2);
      await pictures.evaluateAll(images=>Promise.all(images.map(img=>img.decode())));
      await capture('rewrite');
      await rewrite.locator('.rw-review').click();
      const plan=page.locator('#runPlan[open]');
      await plan.waitFor();
      const steps=await plan.locator('.rp-step[data-run=true]').evaluateAll(rows=>rows.map(r=>r.dataset.id));
      if(fork){
        assert.equal(steps.length,2);
        assert.ok(steps.every(id=>!doc.nodes.some(n=>n.id===id)));
      }else assert.deepEqual(steps,[doc.nodes[6].id,doc.nodes[8].id]);
      const jobs=async()=>(await (await page.request.get('/api/jobs')).json()).jobs;
      assert.equal((await jobs()).length,4);
      await capture('rewrite-plan');
      await plan.locator('.rp-start').click();
      await page.locator('#branchProgress').waitFor();
      await page.locator('#branchProgress').waitFor({state:'hidden',timeout:420000});
      const revised=(await save()).document;
      assert.deepEqual(revised.timeline,seq);
      const target=revised.groups.at(-1);
      const nodes=target.ids.map(id=>revised.nodes.find(n=>n.id===id));
      assert.deepEqual(steps,[nodes[6].id,nodes[8].id]);
      if(fork){
        assert.equal(revised.groups.length,2);
        assert.equal(revised.nodes.length,20);
        assert.equal(revised.edges.length,16);
        assert.deepEqual(revised.nodes.slice(0,10),project.document.nodes);
        assert.deepEqual(revised.edges.slice(0,8),doc.edges);
        assert.deepEqual(revised.groups[0],doc.groups[0]);
        for(const i of [2,4,7,9])assert.equal(nodes[i].shotFamily,doc.nodes[i].id);
      }else{
        assert.deepEqual(revised.nodes.slice(0,5),project.document.nodes.slice(0,5));
        assert.deepEqual(revised.edges,doc.edges);
        assert.deepEqual(revised.groups,doc.groups);
      }
      assert.equal(nodes[5].prompt,night);
      assert.equal(nodes[6].versions.at(-1).params.prompt,night);
      assert.equal(nodes[8].versions.at(-1).params.url,nodes[6].versions.at(-1).url);
      for(const i of [6,8]){
        assert.equal(nodes[i].versions.length,2);
        assert.deepEqual(nodes[i].versions[0],project.document.nodes[i].versions[0]);
      }
      assert.equal((await jobs()).length,6);
      if(fork){
        await page.click('#fit');
        await page.locator('#groups [data-group="'+target.id+'"]').click({button:'right'});
        await page.locator('#menu').getByText('切换镜头组',{exact:true}).click();
      }else await page.click('#timeline [data-action=conform]');
      const conform=page.locator('#conform[open]');
      await conform.waitFor();
      const selected=conform.locator('.cf-row:has(.cf-check:checked)');
      assert.equal(await selected.count(),1);
      assert.equal(await selected.getAttribute('data-key'),'clips:1');
      if(fork){
        assert.equal(await conform.locator('.cf-branch-name').textContent(),'极光海岸');
        assert.equal(await conform.locator('.cf-same-take').count(),1);
        await selected.locator('.cf-preview').click();
        await conform.locator('.cf-batch').click();
        await conform.locator('.cf-apply:enabled').waitFor();
      }
      await capture('sync');
      await conform.locator('.cf-apply').click();
      await conform.waitFor({state:'hidden'});
      const synced=(await save()).document.timeline;
      const take=nodes[8].versions.at(-1);
      assert.equal(synced.clips[1].url,take.url);
      assert.equal(synced.clips[1].assetId,take.id);
      const cut=structuredClone(seq);
      Object.assign(cut.clips[1],{url:take.url,assetId:take.id,name:synced.clips[1].name});
      if(fork)cut.clips[1].originNodeId=nodes[9].id;
      assert.deepEqual(synced,cut);
      await page.click('#undo');
      assert.deepEqual((await save()).document.timeline,seq);
      await page.click('#redo');
      await page.locator('.tl-caption').nth(1).click();
      await page.click('#timeline [data-action=export]');
      await page.waitForSelector('.tl-download:visible',{timeout:60000});
      const final=await save();
      assert.deepEqual(final.document.exports.map(v=>v.sequence),[synced,seq]);
      const full=await page.request.get('/api/projects/'+project.id+'/bundle?version='+final.version);
      assert.ok(full.ok());
      await writeFile(process.env.YUKII_REVISION_BUNDLE,await full.body());
      await capture('revision');
      console.log('PASS second shot rewrite, six total jobs, explicit timeline sync, undo and both exports');
    }
    assert.deepEqual(errors,[]);
    console.log('PASS script to two LCM/SVD branches and a caption-aligned dissolve');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
