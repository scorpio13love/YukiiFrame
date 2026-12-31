/** Find results in folded groups and distinguish the cut from the active take. */
const assert=require('node:assert/strict');
const {chromium}=require('playwright');

(async()=>{
  const baseURL=process.env.YUKII_URL;
  assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(baseURL)&&new URL(baseURL).port!=='7821');
  const browser=await chromium.launch({channel:'chrome',headless:true});
  const page=await browser.newPage({baseURL,viewport:{width:1440,height:900}});
  const l=selector=>page.locator(selector),errors=[];
  page.setDefaultTimeout(7500);
  page.on('pageerror',error=>errors.push(error.message));
  const shot=async name=>{
    if(process.env.YUKII_SHOT_CAPTURE)await page.screenshot({path:'.local/shot-index-'+name+'.png'});
  };
  const open=async()=>{
    if(!await l('.nv-shots').isVisible())await page.click('#minimap [aria-controls=minimap-plane]');
    await l('.nv-shots').waitFor();
    assert.ok(await l('.nv-shots span').evaluate(s=>s.closest('#minimap').getBoundingClientRect().right-
      s.getBoundingClientRect().right>=7));
    if(process.env.YUKII_SHOT_CAPTURE)await l('#minimap').screenshot({path:'.local/shot-index-minimap.png'});
    await page.click('.nv-shots');
    await l('#shotFinder input:focus').waitFor();
  };
  const command=async()=>{
    await page.keyboard.press('Control+k');
    await page.fill('#canvasCommands input','镜头索引');
    await page.keyboard.press('Enter');
    await l('#shotFinder input:focus').waitFor();
  };
  const view=()=>l('#world').evaluate(el=>el.style.transform);
  try{
    const G=await import('../web/graph.js');
    // Adopt the built-in clip and two decoded PNGs from an isolated workspace.
    await page.goto('/',{waitUntil:'networkidle'});
    await page.click('#projects');
    await page.click('#panel .lighthouse-card');
    await l('.result video').waitFor();
    const sample=new URL(page.url()).searchParams.get('project');
    const doc=(await (await page.request.get('/api/projects/'+sample)).json()).document;
    const stills=doc.assets.filter(a=>a.kind==='image');
    assert.equal(stills.length,2);
    const text=G.addNode(doc,'text',0,810,{prompt:'海浪拍打礁石'});
    const gen=G.addNode(doc,'gen',365,810,{modelName:'海岸模型'});
    const result=G.addNode(doc,'result',750,810);
    G.connect(doc,text,gen);G.connect(doc,gen,result);
    gen.versions=stills.map((a,i)=>({...a,params:{...G.settings(doc,gen),seed:907+i,prompt:i?'晨雾中的海岸':'日落时分'}}));
    G.group(doc,new Set([text.id,gen.id,result.id]),'逆光组');
    const v=gen.versions[0];
    doc.timeline.clips.push({id:G.uid(),kind:'image',url:v.url,assetId:v.id,originNodeId:result.id,
      name:'礁石特写',start:0,duration:2});
    const sibling=G.addNode(doc,'result',1260,810);
    G.connect(doc,gen,sibling);
    sibling.pinned=v.id;
    for(let i=0;i<25;i++)G.addNode(doc,'result',i%5*430,1500+Math.floor(i/5)*510);
    doc.view={x:78,y:54,k:.72};
    const post=await page.request.post('/api/projects',{data:{title:'Shot index',document:doc}});
    assert.ok(post.ok(),await post.text());
    const {id}=await post.json();
    await page.evaluate(([project,group])=>localStorage.setItem('yukiiframe.groups.'+project,JSON.stringify([group])),
      [id,doc.groups[0].id]);
    await page.goto('/?project='+id,{waitUntil:'networkidle'});
    await l('.gf-compact').waitFor();
    const before=await view(),videos=await l('video').count();
    await shot('map');
    await open();
    const input=l('#shotFinder input'),rows=l('.sf-row');
    assert.equal(await l('#shotFinder output').textContent(),'28 个镜头');
    assert.ok(await rows.count()<12);
    assert.equal(await l('video').count(),videos);
    const filter=key=>l('#shotFinder [data-filter='+key+']');
    assert.equal(await filter('pending').locator('span').textContent(),'25');
    assert.equal(await filter('ready').locator('span').textContent(),'1');
    assert.equal(await filter('used').locator('span').textContent(),'2');
    assert.equal(await l('.sf-other').getAttribute('data-id'),result.id);
    assert.match(await l('.sf-other small').innerText(),/V2 \/ 2 · 轨上 V1/);
    await shot('list');
    await page.keyboard.press('Control+End');
    await page.waitForFunction(()=>document.querySelector('.sf-row[aria-selected=true] .sf-no')?.textContent==='28');
    await input.fill('不存在的镜头');
    assert.ok(await l('.sf-empty').isVisible());
    await page.keyboard.press('Enter');
    assert.ok(await input.isVisible());
    await input.fill('');
    await filter('ready').click();
    assert.equal(await rows.getAttribute('data-id'),sibling.id,'same bytes on another result do not mark it in-use');
    await filter('used').click();
    await input.fill('逆光组 908 礁石');
    assert.equal(await rows.getAttribute('data-id'),result.id);
    await page.keyboard.press('Escape');
    await l('#shotFinder').waitFor({state:'hidden'});
    assert.equal(await view(),before);
    await command();
    await page.evaluate(()=>{
      window.forwarded=0;
      document.addEventListener('keydown',e=>{if(e.key==='Enter')window.forwarded++;});
    });
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Control+Enter');
    await l('#shotFinder').waitFor({state:'hidden'});
    assert.equal(await page.evaluate(()=>window.forwarded),0);
    assert.equal(await l('.node.selected').getAttribute('id'),result.id);
    assert.equal(await l('.gf-compact').count(),0);
    assert.notEqual(await view(),before);
    assert.ok(await page.isDisabled('#undo'));
    await page.setViewportSize({width:360,height:640});
    await l('#minimap[data-closed]').waitFor();
    await open();
    const fits=await l('#shotFinder').evaluate(e=>e.scrollWidth<=e.clientWidth&&e.getBoundingClientRect().right<=innerWidth);
    assert.ok(fits);
    await shot('narrow');
    await filter('pending').click();
    await rows.first().click();
    assert.equal(await l('.node.selected').getAttribute('id'),doc.nodes.at(-25).id);
    assert.deepEqual(errors,[]);
    console.log('PASS shot index, version identity, folded results, virtual rows, search, keyboard and narrow screens');
  }catch(e){await shot('error');throw e;}
  finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
