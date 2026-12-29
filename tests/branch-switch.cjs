/** Switch a real cut between storyboard revisions in the isolated editor. */
const assert=require('node:assert/strict');
const {chromium}=require('playwright');

async function fixture(page,G){
  const {buildBoard}=await import('../web/story-plan.js');
  async function post(route,data,headers){
    const reply=await page.request.post('/api/'+route,{data,headers});
    assert.ok(reply.ok(),await reply.text());
    return reply.json();
  }
  const images=await page.evaluate(()=>['red','blue'].map(color=>{
    const canvas=document.createElement('canvas');
    canvas.width=160;canvas.height=90;
    const ctx=canvas.getContext('2d');
    ctx.fillStyle=color;
    ctx.fillRect(0,0,canvas.width,canvas.height);
    return canvas.toDataURL().split(',')[1];
  }));
  // Identical filenames, and every shot starts from the exact same red take.
  const [red,blue]=await Promise.all(images.map(data=>post('assets',Buffer.from(data,'base64'),
    {'Content-Type':'image/png','X-File-Name':'shot.png'})));
  const {document:doc,outputs,group}=buildBoard(G.createDocument(true),{
    name:'日间',shots:['Harbor','Cove','Beacon'],seed:41,video:false,format:'landscape'
  });
  doc.assets.push(red,blue);
  const unrelated=G.addNode(doc,'asset',1160,0,{asset:red});
  for(const result of outputs){
    const gen=G.source(doc,result,'result');
    gen.versions.push({...red,params:G.settings(doc,gen)});
    if(result===outputs[2]){
      gen.versions.push({...blue,params:{...G.settings(doc,gen),seed:88}});
      result.pinned=red.id;
    }
  }
  const clip=(node,extra)=>({id:G.uid(),kind:'image',assetId:red.id,url:red.url,name:red.name,
    originNodeId:node.id,duration:1,start:0,...extra});
  doc.timeline={width:1280,height:720,fps:24,workArea:{first:6,end:84},audio:[],
    clips:[
      clip(outputs[0],{duration:1.5,fadeOut:.125,fit:'cover',
        camera:[{t:0,x:0,y:.5,zoom:1.25},{t:1,x:1,y:.5,zoom:1.5}]}),
      clip(outputs[1],{duration:1.25,transition:{type:'dissolve',duration:.25}}),
      clip(outputs[2]),clip(unrelated)
    ],
    overlays:[clip(outputs[0],{at:.5,duration:.75,x:.25,y:.1,scale:.3,opacity:.8})],
    cutaways:[clip(outputs[0],{at:2.75,duration:.375,fadeIn:.125,fit:'cover'})],
    captions:[{id:G.uid(),start:.25,end:.875,text:'海岸',position:'bottom',style:'plain'}]};
  const {id}=await post('projects',{title:'Branch switch',document:doc});
  await page.goto('/?project='+id,{waitUntil:'networkidle'});
  return {path:'/api/projects/'+id,original:group,outputs,red,blue};
}

async function picture(page,asset,channel){
  await page.waitForFunction(({url,channel})=>{
    const image=[...document.querySelectorAll('#conform .cf-mount .tl-picture img')]
      .find(img=>img.getClientRects().length&&img.currentSrc.endsWith(url)&&img.naturalWidth);
    if(!image)return false;
    const ctx=document.createElement('canvas').getContext('2d');
    ctx.drawImage(image,0,0,1,1);
    const rgb=ctx.getImageData(0,0,1,1).data;
    return rgb[channel]>220&&rgb[2-channel]<30;
  },{url:asset.url,channel});
}

(async()=>{
  const baseURL=process.env.YUKII_URL?.replace(/\/$/,'');
  assert.ok(/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(baseURL)&&new URL(baseURL).port!=='7821',
    'Use the isolated local editor');
  const browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-gpu']});
  try{
    const G=await import('../web/graph.js');
    const page=await browser.newPage({baseURL,viewport:{width:1620,height:1020},serviceWorkers:'block'});
    page.setDefaultTimeout(10000);
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    page.on('request',r=>{
      if(r.method()==='POST'&&/\/api\/(jobs|runs)(\/|$)/.test(r.url()))errors.push(r.url());
    });
    const {path,original,outputs,red,blue}=await fixture(page,G);
    async function read(){
      const response=await page.request.get(path);
      assert.ok(response.ok());
      return response.json();
    }
    async function save(){
      await page.click('#saved');
      await page.waitForFunction(()=>document.querySelector('#saved').textContent==='本机已保存');
      const {document:{view,...doc}}=await read();
      return doc;
    }
    async function menu(group,label){
      if(await page.isVisible('#timeline'))await page.click('#cut');
      await page.click('#fit');
      await page.locator('#groups [data-group="'+group.id+'"]').click({button:'right'});
      await page.locator('#menu').getByText(label,{exact:true}).click();
    }
    const initial=await save();
    await menu(original,'批量改稿');
    const rewrite=page.locator('#rewriteDialog[open]');
    await rewrite.locator('.rw-prompt').first().fill('Harbor at night');
    await rewrite.locator('.rw-fork').check();
    await rewrite.locator('.rw-name').fill('夜间');
    await rewrite.locator('.rw-apply').click();
    await rewrite.waitFor({state:'hidden'});
    const forked=await save();
    assert.deepEqual(forked.timeline,initial.timeline);
    const target=forked.groups.at(-1);
    assert.equal(target.name,'夜间');
    const copies=forked.nodes.filter(n=>n.type==='result'&&target.ids.includes(n.id));
    assert.deepEqual(copies.map(n=>n.shotFamily),outputs.map(n=>n.id));
    assert.equal(copies[2].pinned,red.id);
    await page.reload({waitUntil:'networkidle'});
    assert.deepEqual(await save(),forked);

    // Simulate one finished take without starting inference. Reverse the
    // group's saved result order so positional matching would hit the pin.
    const record=await read(),doc=record.document;
    const newer=G.source(doc,copies[0],'result');
    newer.versions.push({...blue,params:G.settings(doc,newer)});
    G.orderGroup(doc,doc.groups.at(-1),[...copies].reverse().map(n=>({...G.media(doc,n),originNodeId:n.id})));
    const update=await page.request.put(path,{data:{title:record.title,version:record.version,document:doc}});
    assert.ok(update.ok(),await update.text());
    await page.reload({waitUntil:'networkidle'});
    const before=await save();
    const dialog=page.locator('#conform.cf-branch[open]'),ui=key=>dialog.locator('.cf-'+key);
    const row=key=>dialog.locator('.cf-row[data-key="'+key+'"]');
    const check=key=>row(key).locator('.cf-check');
    const checked=()=>dialog.locator('.cf-row:has(.cf-check:checked)')
      .evaluateAll(rows=>rows.map(r=>r.dataset.key).sort());
    async function open(group){
      await menu(group,'切换镜头组');
      await dialog.waitFor();
      assert.equal(await ui('branch-name').textContent(),group.name);
      assert.equal(await row('clips:3').count(),0,'Do not touch unrelated uses of the same image');
    }
    async function close(action){
      await ui(action).click();
      await dialog.waitFor({state:'hidden'});
    }
    const changed=['clips:0','cutaways:0','overlays:0'];
    await open(target);
    assert.equal(await ui('row').count(),5);
    assert.deepEqual(await checked(),changed);
    for(const key of ['clips:1','clips:2']){
      assert.ok(await row(key).evaluate(el=>el.classList.contains('cf-same-take')));
      assert.ok(await check(key).isEnabled());
    }
    await row('clips:0').locator('.cf-preview').click();
    await picture(page,blue,2);
    await ui('original').click();
    await picture(page,red,0);
    await ui('batch').click();
    await picture(page,blue,2);
    await ui('play').click();
    await page.waitForFunction(()=>document.querySelector('#conform .cf-frame').textContent!=='第 1 帧');
    await ui('play').click();
    assert.deepEqual((await read()).document.timeline,before.timeline);
    await close('cancel');
    assert.deepEqual(await save(),before);
    assert.ok(await page.isDisabled('#undo'));

    await open(target);
    assert.deepEqual(await checked(),changed);
    await check('clips:1').check(); // source-only switch, same image
    await close('apply');
    const expected=structuredClone(before),edit=expected.timeline;
    for(const clip of [edit.clips[0],edit.overlays[0],edit.cutaways[0]]){
      Object.assign(clip,{originNodeId:copies[0].id,assetId:blue.id,url:blue.url,name:blue.name});
    }
    edit.clips[1].originNodeId=copies[1].id;
    assert.deepEqual(await save(),expected);
    await page.click('#undo');
    assert.deepEqual(await save(),before);
    await page.click('#redo');
    assert.deepEqual(await save(),expected);
    await page.reload({waitUntil:'networkidle'});
    assert.deepEqual(await save(),expected);

    // Blue exists on the third original generator, not the first. Its
    // presence elsewhere must never authorize replacing the first shot.
    await open(original);
    assert.deepEqual(await checked(),[]);
    assert.ok(await ui('apply').isDisabled());
    for(const key of changed){
      assert.match(await row(key).innerText(),/未找到原片历史/);
      await check(key).check();
    }
    await check('clips:1').check();
    await close('apply');
    assert.deepEqual(await save(),before);
    assert.deepEqual(errors,[]);
    console.log('PASS fork, reordered result IDs, pin, preview, source-only switch and round trip across three tracks');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
