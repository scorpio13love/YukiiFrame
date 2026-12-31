/** Check a real cut from the canvas through review, replacement and encoded output. */
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {mkdtemp,readFile,rm,rmdir}=require('node:fs/promises');
const {tmpdir}=require('node:os');
const path=require('node:path');
const {chromium}=require('playwright');
const ffmpeg=process.env.YUKII_FFMPEG||'ffmpeg';

async function variant(page,short=false){
  const dir=await mkdtemp(path.join(tmpdir(),'yukii-cut-'));
  const name=short?'short.mp4':'mono.mp4',file=path.join(dir,name);
  try{
    execFileSync(ffmpeg,['-v','error','-i',path.resolve(__dirname,'../web/lighthouse.mp4'),
      '-vf',short?'scale=320:192':'hue=s=0','-frames:v',short?'22':'111','-c:v','libx264',
      '-preset','ultrafast','-threads','1','-pix_fmt','yuv420p','-movflags','+faststart',file],{windowsHide:true});
    const response=await page.request.post('/api/assets',{data:await readFile(file),
      headers:{'Content-Type':'video/mp4','X-File-Name':name}});
    assert.ok(response.ok(),await response.text());
    return response.json();
  }finally{await rm(file,{force:true});await rmdir(dir);}
}

(async()=>{
  const baseURL=process.env.YUKII_URL;
  assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(baseURL)&&new URL(baseURL).port!=='7821');
  const browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-gpu']});
  const page=await browser.newPage({baseURL,viewport:{width:1440,height:900}});
  page.setDefaultTimeout(9500);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const loc=s=>page.locator(s);
  const save=async()=>{
    await page.click('#saved');
    await page.waitForFunction(()=>document.querySelector('#saved').textContent==='本机已保存');
    const id=new URL(page.url()).searchParams.get('project');
    return (await (await page.request.get('/api/projects/'+id)).json()).document;
  };
  const shot=async name=>{
    if(process.env.YUKII_LINK_SHOTS)await page.screenshot({path:'.local/link-'+name+'.png'});
  };
  try{
    await page.goto('/',{waitUntil:'networkidle'});
    await page.click('#projects');
    await page.click('#panel .lighthouse-card');
    await page.waitForSelector('.result .cut-jump');
    const doc=await save();
    const gen=doc.nodes.find(n=>n.video),out=doc.nodes.find(n=>n.type==='result');
    const before=gen.versions[0],short=await variant(page,true),mono=await variant(page);
    doc.assets.push(short,mono);
    gen.versions.push({...short,params:{...before.params,seed:234,segments:1,frames:22,video_size:'384x224'}},
      {...mono,params:{...before.params,seed:235}});
    out.pinned=before.id;
    Object.assign(doc.timeline.clips[1],{speed:.5,muted:true,fit:'cover',
      camera:[{t:0,x:0,y:0,zoom:1},{t:1,x:.8,y:1,zoom:1.5}]});
    const response=await page.request.post('/api/projects',{data:{title:'Pair review',document:doc}});
    assert.ok(response.ok(),await response.text());
    const {id}=await response.json();
    await page.goto('/?project='+id+'&timeline=1',{waitUntil:'networkidle'});
    const jump=loc('.result .cut-jump');
    const selected=loc('.tl-visual .tl-clip[aria-pressed=true]');
    const original=(await save()).timeline;
    const [head,tail]=original.clips;
    assert.equal(await jump.innerText(),'在轨 2');
    await jump.click();
    assert.equal(await selected.getAttribute('data-id'),head.id);
    await jump.click();
    assert.equal(await selected.getAttribute('data-id'),tail.id);
    await shot('uses');
    for(const width of [320,390,511,801,1440]){
      await page.setViewportSize({width,height:900});
      const fits=await loc('.tl-props').evaluate(e=>e.scrollWidth<=e.clientWidth+1&&e.scrollHeight<=e.clientHeight+1);
      assert.ok(fits,'Clipped controls at '+width+'px');
    }
    await loc('.tl-board-pick').click();
    assert.match(await loc('.rb-target').innerText(),/主画面 2/);
    assert.ok(await loc('.rb-replace').first().isDisabled());
    assert.equal(await loc('.rb-col video').last().getAttribute('src'),mono.url);
    await page.waitForFunction(()=>document.querySelector('.rb-scrub')?.value==='57');
    await loc('.rb-wipe-switch').click();
    await shot('compare');
    await loc('.rb-replace').last().click();
    await page.waitForFunction(()=>document.querySelector('#notice').textContent.includes('已更新主画面'));
    const changed=await save(),replacement=changed.timeline.clips[1];
    assert.equal(replacement.url,mono.url);
    assert.equal(replacement.assetId,mono.id);
    assert.equal(changed.nodes.find(n=>n.id===out.id).pinned,before.id);
    assert.deepEqual(changed.timeline.clips[0],head);
    for(const key of ['id','originNodeId','duration','start','speed','muted','fit','camera'])
      assert.deepEqual(replacement[key],tail[key],key);
    assert.equal(await loc('.result-take.on-track').count(),2);
    assert.equal(await jump.innerText(),'在轨 1');
    assert.equal(await selected.getAttribute('data-id'),tail.id);
    await page.click('#undo');
    assert.deepEqual((await save()).timeline,original);
    await page.click('#redo');
    assert.deepEqual((await save()).timeline,changed.timeline);
    await page.reload({waitUntil:'networkidle'});
    assert.equal((await save()).timeline.clips[1].url,mono.url);
    if(!await page.isVisible('#timeline'))await page.click('.cut-jump');
    await loc('.result-take').nth(1).click();
    assert.equal(await jump.innerText(),'其他版在轨 2');
    await loc('.tl-visual .tl-clip').first().click();
    await loc('.tl-board-pick').click();
    assert.equal(await loc('.rb-col video').last().getAttribute('src'),short.url);
    await loc('.rb-replace').last().click();
    await page.waitForFunction(()=>document.querySelector('#notice').textContent.includes('需要到'));
    assert.deepEqual((await save()).timeline,changed.timeline);
    await loc('.take-board').click();
    assert.equal(await loc('.rb-col').count(),2);
    await loc('.rb-close').click();
    await page.click('[data-action=export]');
    const link=loc('.tl-download:visible');
    await link.waitFor({timeout:50000});
    const mp4=await page.request.get(await link.getAttribute('href'));
    const rgb=execFileSync(ffmpeg,['-v','error','-i','pipe:0','-map','0:v:0','-vf','scale=1:1',
      '-pix_fmt','rgb24','-f','rawvideo','-'],{input:await mp4.body(),windowsHide:true,timeout:30000});
    assert.equal(rgb.length,111*3);
    const chroma=i=>{const p=rgb.subarray(i*3,i*3+3);return Math.max(...p)-Math.min(...p);};
    assert.ok(chroma(5)>8);
    assert.ok(chroma(85)<5);
    // Two result nodes can share every version. A matching file alone must
    // never cause a jump to the sibling's cut or an edit to its locked layer.
    const G=await import('../web/graph.js');
    const pictures=G.createDocument(),[,stillGen,stillOut]=pictures.nodes;
    const branch=G.addNode(pictures,'result',750,520);
    G.connect(pictures,stillGen,branch);
    const [day,night]=doc.assets.filter(a=>a.kind==='image');
    pictures.assets=[day,night];
    stillGen.versions=pictures.assets.map((a,i)=>({...a,params:{width:640,height:384,seed:11+i}}));
    stillOut.pinned=branch.pinned=day.id;
    const still={assetId:day.id,url:day.url,kind:'image',name:'Day',start:0,originNodeId:stillOut.id};
    const layer={...still,at:1,duration:1,x:.8,y:.2,scale:.35,opacity:.8};
    pictures.timeline={width:640,height:384,fps:24,audio:[],
      clips:[{...still,id:'bg',duration:4}],videoTracks:[{name:'Front'},{locked:true,name:'Locked'}],
      overlays:[{...layer,id:'over',track:0},{...layer,id:'locked',track:1,originNodeId:branch.id}],
      cutaways:[{...still,id:'alt',at:2,duration:1,fit:'cover'}]};
    const photos=await page.request.post('/api/projects',{data:{title:'Separate branches',document:pictures}});
    assert.ok(photos.ok(),await photos.text());
    await page.goto('/?project='+(await photos.json()).id+'&timeline=1',{waitUntil:'networkidle'});
    const jumps=loc('.result .cut-jump');
    assert.deepEqual(await jumps.allInnerTexts(),['在轨 3','在轨 1']);
    const firstCut=await save();
    await jumps.last().click();
    await loc('.tl-props .vt-open').waitFor();
    assert.equal(await loc('.tl-board-pick').count(),0);
    await jumps.first().click();
    await jumps.first().click();
    await page.waitForSelector('.tl-overlay-title .tl-board-pick');
    await shot('overlay');
    await loc('.tl-board-pick').click();
    await loc('.rb-replace').last().click();
    await page.waitForFunction(()=>document.querySelector('#notice').textContent.includes('已更新画中画'));
    const inWindow=(await save()).timeline;
    assert.equal(inWindow.overlays[0].url,night.url);
    assert.equal(inWindow.overlays[0].originNodeId,stillOut.id);
    assert.equal(inWindow.overlays[0].opacity,.8);
    assert.deepEqual(inWindow.overlays[1],firstCut.timeline.overlays[1]);
    assert.deepEqual(inWindow.clips,firstCut.timeline.clips);
    await page.click('.tl-cutaway-track .tl-clip');
    await shot('cutaway');
    await page.click('.tl-cutaway-title .tl-board-pick');
    await loc('.rb-replace').last().click();
    await page.waitForFunction(()=>document.querySelector('#notice').textContent.includes('已更新替换镜头'));
    const withInsert=(await save()).timeline;
    assert.equal(withInsert.cutaways[0].url,night.url);
    assert.deepEqual(withInsert.overlays,inWindow.overlays);
    await page.click('#undo');
    assert.deepEqual((await save()).timeline,inWindow);
    assert.deepEqual(errors,[]);
    console.log('PASS exact uses, comparison, scoped swap, retained edit, short media, undo, redo, reload, 111 decoded frames');
  }catch(e){
    await shot('failed');
    console.error(errors,await loc('#notice').textContent());throw e;
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
