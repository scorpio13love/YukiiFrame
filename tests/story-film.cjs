/** Opt-in GPU workflow. Use python tools/test_browser.py --story. */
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
    assert.deepEqual(errors,[]);
    console.log('PASS script to two LCM/SVD branches and a caption-aligned dissolve');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
