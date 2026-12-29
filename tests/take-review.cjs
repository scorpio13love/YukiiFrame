/** Real H.264 clips, project storage and Chrome compositing. Run via tools/test_browser.py. */
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {mkdtemp,readFile,rm,rmdir}=require('node:fs/promises');
const {tmpdir}=require('node:os');
const path=require('node:path');
const {chromium}=require('playwright');

async function fixture(page){
  const {createDocument,addNode,connect}=await import('../web/graph.js');
  const post=async(endpoint,data,headers)=>{
    const response=await page.request.post('/api/'+endpoint,{data,headers});
    assert.ok(response.ok(),await response.text());
    return response.json();
  };
  async function upload(color,duration){
    const dir=await mkdtemp(path.join(tmpdir(),'yukii-review-'));
    const name=color+'.mp4',file=path.join(dir,name);
    try{
      execFileSync(process.env.YUKII_FFMPEG,['-nostdin','-v','error','-f','lavfi',
        '-i','color='+color+':s=320x180:r=24:d='+duration,'-c:v','libx264','-threads','1',
        '-bf','0','-pix_fmt','yuv420p','-movflags','+faststart',file],{windowsHide:true,timeout:30000});
      return await post('assets',await readFile(file),{'Content-Type':'video/mp4','X-File-Name':name});
    }finally{await rm(file,{force:true});await rmdir(dir);}
  }
  const red=await upload('red',5),blue=await upload('blue',2),green=await upload('lime',5);
  const doc=createDocument(true);
  doc.assets=[red,blue,green];
  const versions=doc.assets.map((a,i)=>({...a,params:{seed:40+i,steps:12,fps:7,motion_bucket_id:50+i*50}}));
  const gen=addNode(doc,'gen',30,30,{video:true,steps:12,versions});
  const result=addNode(doc,'result',430,30,{pinned:red.id});
  connect(doc,gen,result);
  const base={assetId:red.id,url:red.url,name:red.name,kind:'video',sourceDuration:5};
  doc.timeline={width:1280,height:720,fps:24,audio:[],clips:[
    {...base,id:'head',originNodeId:result.id,start:2.5,duration:2,fit:'contain'},
    {...base,id:'slow',originNodeId:result.id,start:.5,duration:2,speed:.5,
      fit:'cover',camera:[{t:0,x:0,y:0,zoom:1},{t:1,x:1,y:1,zoom:2}],
      muted:true,volume:.4,fadeIn:.25,fadeOut:.25},
    // A detached use of the same file must stay independent of batch changes.
    {...base,id:'detached',start:0,duration:1,transition:{type:'dissolve',duration:.25}},
  ],workArea:{first:10,end:99}};
  const {id}=await post('projects',{title:'Take review',document:doc});
  return {id,red,blue,green,result};
}

(async()=>{
  const baseURL=process.env.YUKII_URL;
  assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(baseURL)&&new URL(baseURL).port!=='7821',
    'Use the isolated YUKII_URL from tools/test_browser.py');
  const browser=await chromium.launch({channel:'chrome',headless:true,
    args:['--disable-gpu','--disable-accelerated-video-decode']});
  try{
    const page=await browser.newPage({baseURL,viewport:{width:1640,height:1040},serviceWorkers:'block'});
    page.setDefaultTimeout(10000);
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    page.on('request',r=>{
      if(r.method()==='POST'&&/\/api\/(jobs|runs|exports)(\/|$)/.test(r.url()))errors.push(r.url());
    });
    const {id,red,blue,green,result}=await fixture(page);
    await page.goto('/?project='+id+'&timeline=1',{waitUntil:'networkidle'});
    const read=async()=>{
      const response=await page.request.get('/api/projects/'+id);
      assert.ok(response.ok());
      return (await response.json()).document;
    };
    const save=async()=>{
      await page.click('#saved');
      await page.waitForFunction(()=>document.querySelector('#saved').textContent==='本机已保存');
      return read();
    };
    const before=await save();
    // Undo/redo re-centres the canvas around the visible timeline. The
    // viewport is deliberately excluded from the editor's revision history.
    const content=({view,...doc})=>doc;
    const dialog=page.locator('#takeReview');
    const ui=key=>dialog.locator('.tk-'+key);
    const card=a=>dialog.locator('.tk-card[data-id="'+a.id+'"]');
    const open=async()=>{
      await page.click('.tl-visual .tl-clip[data-id=slow]');
      await page.click('.tl-takes');
      await dialog.waitFor();
    };
    const frame=async index=>{
      await dialog.locator('.tk-seek:enabled').waitFor();
      await ui('seek').evaluate((slider,i)=>{
        slider.value=String(i);
        slider.dispatchEvent(new Event('input',{bubbles:true}));
      },index);
      await at(index);
    };
    const at=index=>page.waitForFunction(i=>Number(document.querySelector('#takeReview .tk-seek')?.value)===i,index);
    // Read the actual timeline player rather than the version thumbnails.
    // Absolute frame 72 (3s) maps to .5s + 1s * .5 = 1s in the source.
    async function picture(asset,channel){
      await page.waitForFunction(({url,channel})=>{
        const video=[...document.querySelectorAll('.tl-screen .tl-frame .tl-picture video')]
          .find(v=>v.getClientRects().length&&v.currentSrc.endsWith(url));
        if(!video||video.readyState<2||video.seeking||Math.abs(video.currentTime-1)>.01||
            video.playbackRate!==.5||!video.muted||!video.style.transform.includes('scale'))return false;
        const ctx=document.createElement('canvas').getContext('2d');
        ctx.drawImage(video,0,0,1,1);
        const rgb=ctx.getImageData(0,0,1,1).data;
        return rgb[channel]>220&&rgb[(channel+1)%3]<30&&rgb[(channel+2)%3]<30;
      },{url:asset.url,channel});
    }
    const close=async key=>{
      if(key==='Escape')await page.keyboard.press(key);
      else await ui(key).click();
      await dialog.waitFor({state:'hidden'});
    };
    function verify(after,targets,asset){
      assert.deepEqual(after.nodes,before.nodes);
      assert.deepEqual(after.edges,before.edges);
      assert.equal(after.nodes.find(n=>n.id===result.id).pinned,red.id);
      const expected=structuredClone(before.timeline);
      for(const c of expected.clips)if(targets.includes(c.id)){
        Object.assign(c,{url:asset.url,assetId:asset.id,name:asset.name,sourceDuration:asset===blue?2:5});
      }
      assert.deepEqual(after.timeline,expected);
    }

    await open();
    assert.equal(await ui('seek').getAttribute('min'),'48');
    assert.equal(await ui('seek').getAttribute('max'),'95');
    assert.match(await ui('all').innerText(),/2/);
    await frame(72);
    await picture(red,0);
    await card(blue).click();
    await picture(blue,2);
    await ui('original').click();
    await picture(red,0);
    await ui('original').click();
    await picture(blue,2);
    await ui('prev').click();await at(71);
    await ui('next').click();await at(72);
    await ui('loop').click();
    assert.equal(await ui('loop').getAttribute('aria-pressed'),'false');
    await ui('play').click();
    await page.waitForFunction(()=>Number(document.querySelector('.tk-seek').value)>72);
    await ui('play').click();
    await ui('loop').click();
    await frame(93);
    await ui('play').click();
    await page.waitForFunction(()=>{
      const i=Number(document.querySelector('.tk-seek').value);
      return i>=48&&i<72;
    });
    await ui('play').click();
    await ui('all').click();
    await page.waitForFunction(()=>document.querySelector('.tk-apply').disabled&&
      /4\.5.*2/.test(document.querySelector('.tk-note').textContent));
    await ui('single').click();
    await dialog.locator('.tk-apply:enabled').waitFor();
    assert.deepEqual(await read(),before);
    await close('cancel');
    await page.route('**'+green.url,r=>r.fulfill({status:404,body:'missing'}));
    await open();await card(green).click();
    await page.waitForFunction(()=>document.querySelector('.tk-apply').disabled&&
      /无法/.test(document.querySelector('.tk-note').textContent));
    await close('cancel');
    await page.unroute('**'+green.url);
    for(const key of ['close','Escape']){
      await open();await card(green).click();await frame(72);
      await picture(green,1);
      await close(key);
    }
    assert.deepEqual(await save(),before);
    assert.ok(await page.locator('#undo').isDisabled());

    await open();await card(blue).click();await ui('single').click();
    await close('apply');
    verify(await save(),['slow'],blue);
    await page.click('#undo');
    assert.deepEqual(content(await save()),content(before));
    await open();await card(green).click();await ui('all').click();
    await close('apply');
    const batch=await save();
    verify(batch,['head','slow'],green);
    await page.click('#undo');
    assert.deepEqual(content(await save()),content(before));
    await page.click('#redo');
    assert.deepEqual(content(await save()),content(batch));
    await page.reload({waitUntil:'networkidle'});
    assert.deepEqual(content(await save()),content(batch));
    assert.deepEqual(errors,[]);
    console.log('Timeline preview, timing, duration checks, cancel, batch, undo and reload passed.');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
