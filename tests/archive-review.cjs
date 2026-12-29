/** Isolated browser, real project store, PNG compositor and archive packaging. */
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const {readFile}=require('node:fs/promises');

(async()=>{
  const {createDocument,addNode,group}=await import('../web/graph.js');
  const baseURL=process.env.YUKII_URL;
  assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(baseURL)&&new URL(baseURL).port!=='7821');
  const browser=await chromium.launch({channel:'chrome',headless:true});
  const page=await browser.newPage({baseURL,viewport:{width:1366,height:865},serviceWorkers:'block'});
  await page.addInitScript(()=>Object.defineProperty(window,'showSaveFilePicker',{value:undefined}));
  page.setDefaultTimeout(12000);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',r=>{
    if(r.method()==='POST'&&/\/api\/(runs|jobs)$/.test(r.url()))errors.push('Unexpected generation');
  });
  const post=async(path,data,headers)=>{
    const r=await page.request.post('/api/'+path,{data,headers});
    assert.ok(r.ok(),await r.text());
    return r.json();
  };
  async function image(name,color){
    const bytes=await page.evaluate(color=>{
      const canvas=document.createElement('canvas');
      canvas.width=192;canvas.height=108;
      const ctx=canvas.getContext('2d');
      ctx.fillStyle=color;ctx.fillRect(0,0,192,108);
      return canvas.toDataURL().split(',')[1];
    },color);
    return post('assets',Buffer.from(bytes,'base64'),{'Content-Type':'image/png','X-File-Name':name});
  }
  const scene=(item,duration,fps)=>({width:320,height:180,fps,clips:[
    {id:'first',url:item.url,assetId:item.id,kind:'image',duration,start:0,name:item.name}
  ],audio:[]});
  async function pixel(selector){
    await page.waitForSelector(selector+':visible');
    return page.locator(selector).evaluate(img=>{
      const ctx=document.createElement('canvas').getContext('2d');
      ctx.drawImage(img,0,0);return [...ctx.getImageData(10,10,1,1).data];
    });
  }
  const review=async()=>{
    await page.click('#projects');
    await page.getByRole('button',{name:'项目存档',exact:true}).click();
    await page.click('.archive-review');
    await page.waitForSelector('.archive-dialog:visible');
  };
  const tab=key=>page.click('.ar-tab[data-tab='+key+']');
  try{
    const red=await image('sunrise.png','red'),blue=await image('midnight.png','blue');
    const saved=createDocument();
    saved.nodes[0].prompt='Frosty dawn';
    saved.nodes[1].versions=[red,blue].map(a=>({...a,params:{prompt:'Frosty dawn',seed:42}}));
    saved.nodes[2].pinned=red.id;
    group(saved,new Set(saved.nodes.map(n=>n.id)),'Dawn group');
    saved.timeline=scene(red,1,24);
    const overlay={id:'corner',url:blue.url,assetId:blue.id,kind:'image',name:'Corner',
      start:0,at:.25,duration:.5,x:.5,y:.5,opacity:1,scale:.35};
    saved.timeline.overlays=[overlay];
    saved.timeline.clips[0].originNodeId='imageNode';
    saved.timeline.workArea={first:4,end:16};
    const initial=await post('projects',{title:'Shot study',document:saved});
    const path='/api/projects/'+initial.id;
    await post('projects/'+initial.id+'/snapshots',{version:initial.version,title:'First light'});
    const now=createDocument(true);
    addNode(now,'asset',0,0,{asset:blue});
    now.assets=[blue];now.timeline=scene(blue,2,30);
    now.timeline.overlays=[{...overlay,at:1.5}];
    const changed=await page.request.put(path,{data:{title:'Shot study',document:now,version:initial.version}});
    assert.equal(changed.status(),200);
    await page.goto('/?project='+initial.id+'&timeline=1',{waitUntil:'networkidle'});
    async function save(){
      await page.click('#saved');
      await page.waitForFunction(()=>document.getElementById('saved').textContent==='本机已保存');
      assert.equal(new URL(page.url()).searchParams.get('project'),initial.id);
      return (await (await page.request.get(path)).json()).document;
    }
    await review();
    const oldImage='.ap-saved .ap-image',newImage='.ap-current .ap-image';
    const [a,b]=await Promise.all([pixel(oldImage),pixel(newImage)]);
    assert.ok(a[0]>245&&a[2]<10&&b[0]<10&&b[2]>245);
    await page.click('.ap-last');
    await page.waitForSelector(oldImage,{state:'hidden'});
    await page.waitForSelector(newImage+':visible');
    assert.equal(await page.inputValue('.ap-frame'),'60');
    await page.click('.an-next');
    assert.equal(await page.inputValue('.ap-frame'),'1');
    await page.click('.an-prev');
    assert.equal(await page.inputValue('.ap-frame'),'9');
    assert.equal(await page.locator('.an-bar.is-selected').count(),2);
    await page.setViewportSize({width:320,height:550});
    assert.ok(await page.locator('.ar-body').evaluate(e=>e.scrollWidth<=e.clientWidth+2));
    await page.setViewportSize({width:1366,height:865});
    await page.click('.an-after .an-bar[data-id="corner"]');
    assert.equal(await page.inputValue('.ap-frame'),'46');
    await page.waitForSelector('.ap-current[data-index="45"] .ap-image:visible');
    await tab('changes');
    await page.selectOption('[aria-label="改动类别"]','overlays');
    await page.fill('.ar-search','corner');
    await page.click('.ar-jump.ar-before');
    assert.equal(await page.inputValue('.ap-frame'),'9');
    await page.waitForSelector('.ap-saved[data-index="6"] .ap-image:visible');
    await page.waitForSelector('.ap-current[data-index="8"] .ap-image:visible');
    assert.match(await page.textContent('.an-caption'),/Corner/);
    await tab('changes');
    assert.equal(await page.inputValue('.ar-search'),'corner');
    assert.equal(await page.inputValue('[aria-label="改动类别"]'),'overlays');
    await page.click('.ar-jump.ar-after');
    assert.equal(await page.inputValue('.ap-frame'),'46');
    await page.waitForSelector(oldImage,{state:'hidden'});
    await page.waitForSelector(newImage+':visible');
    await page.click('.ar-refresh');
    assert.equal(await page.inputValue('.ap-frame'),'1');
    await tab('changes');
    await page.fill('.ar-search','Frosty dawn');
    assert.ok(await page.locator('.ar-change').count()>0);
    await tab('branches');
    await page.check('.ar-node input[value="imageNode"]');
    const missing='**'+red.url;
    await page.route(missing,r=>r.request().method()==='HEAD'?r.fulfill({status:404}):r.continue());
    await page.click('.ar-branch');
    await page.locator('.ar-footer small').filter({hasText:'无法读取'}).waitFor();
    assert.deepEqual((await (await page.request.get(path)).json()).document.nodes,now.nodes);
    await page.unroute(missing);
    await page.click('.ar-branch');
    await page.waitForSelector('.archive-dialog',{state:'detached'});
    const recovered=await save();
    assert.equal(recovered.nodes.length,4);
    assert.deepEqual(recovered.nodes[0],now.nodes[0]);
    assert.equal(recovered.groups.length,1);
    assert.equal(recovered.edges.length,2);
    assert.equal(recovered.nodes.find(n=>n.type==='gen').versions.length,2);
    assert.equal(recovered.nodes.find(n=>n.type==='result').pinned,red.id);
    assert.ok(!recovered.nodes.some(n=>saved.nodes.find(m=>m.id===n.id)));
    assert.deepEqual(recovered.timeline,now.timeline);
    await page.click('#undo');
    assert.deepEqual((await save()).nodes,now.nodes);
    await page.click('#redo');
    assert.deepEqual((await save()).nodes,recovered.nodes);
    await review();
    await tab('assets');
    await page.fill('.ar-search','sunrise');
    await page.click('.ar-asset');
    const pin=await save();
    assert.equal(pin.nodes.at(-1).asset.url,red.url);
    assert.equal(pin.nodes.length,5);
    assert.equal(pin.assets.filter(a=>a.url===red.url).length,1);
    await review();
    await page.click('.ar-timeline');
    await page.waitForSelector('.archive-dialog',{state:'detached'});
    const edit=await save();
    assert.deepEqual(edit.nodes,pin.nodes);
    assert.equal(edit.timeline.clips[0].url,red.url);
    assert.equal(edit.timeline.clips[0].originNodeId,undefined);
    assert.deepEqual(edit.timeline.workArea,{first:4,end:16});
    await page.click('#undo');
    assert.deepEqual((await save()).timeline,now.timeline);
    await page.click('#redo');
    assert.deepEqual((await save()).timeline,edit.timeline);
    await page.reload({waitUntil:'networkidle'});
    await review();
    assert.equal(await page.locator('.an-nav').count(),0);
    for(const [width,height] of [[390,760],[320,550]]){
      await page.setViewportSize({width,height});
      for(const key of ['preview','changes','branches','assets']){
        await tab(key);
        assert.ok(await page.locator('.ar-body').evaluate(e=>e.scrollWidth<=e.clientWidth+2),key);
        if(key==='changes')assert.ok(await page.locator('.ar-timeline').evaluate(e=>e.scrollWidth<=e.clientWidth));
      }
    }
    await page.keyboard.press('Escape');
    await page.setViewportSize({width:1366,height:865});
    const [zip]=await Promise.all([page.waitForEvent('download'),page.click('.archive-download')]);
    const bytes=await readFile(await zip.path());
    const imported=await post('bundles',bytes,{'Content-Type':'application/zip'});
    assert.notEqual(imported.id,initial.id);
    assert.equal(imported.document.nodes.length,3);
    assert.equal(imported.document.nodes[0].prompt,'Frosty dawn');
    assert.equal(imported.document.timeline.clips[0].originNodeId,'imageNode');
    assert.deepEqual((await save()).nodes,edit.nodes);
    const subtitles=createDocument(true);
    subtitles.timeline={width:320,height:180,fps:24,clips:[],audio:[],captions:[
      {id:'intro',start:0,end:1,text:'Only subtitles',position:'bottom',style:'plain'}
    ]};
    const sub=await post('projects',{title:'Subtitles',document:subtitles});
    await post('projects/'+sub.id+'/snapshots',{version:sub.version,title:'Dialogue'});
    const changedSub=await page.request.put('/api/projects/'+sub.id,{data:{
      title:sub.title,document:now,version:sub.version
    }});
    assert.equal(changedSub.status(),200);
    await page.goto('/?project='+sub.id,{waitUntil:'networkidle'});
    await review();
    await tab('changes');
    await page.click('.ar-timeline');
    await page.waitForSelector('.archive-dialog',{state:'detached'});
    await page.click('#saved');
    await page.waitForFunction(()=>document.getElementById('saved').textContent==='本机已保存');
    const afterSub=(await (await page.request.get('/api/projects/'+sub.id)).json()).document;
    assert.deepEqual(afterSub.timeline,subtitles.timeline);
    assert.deepEqual(afterSub.nodes,now.nodes);
    assert.deepEqual(errors,[]);
    console.log('PASS archive comparison, frame links, edit navigation, timeline, versioned branch, pinned media, undo, reload, ZIP');
  }catch(error){
    if(errors.length)console.error(errors);
    console.error(await page.locator('.ar-footer small,#notice').allTextContents());
    throw error;
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1});
