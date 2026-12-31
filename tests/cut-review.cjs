/** A/B gestures on the compositor, source-duration hints and scoped edits. */
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {chromium}=require('playwright');

async function createScene(page){
  const {createDocument,addNode,connect}=await import('../web/graph.js');
  const post=async(path,data,headers)=>{
    const response=await page.request.post('/api/'+path,{data,headers});
    assert.ok(response.ok(),await response.text());
    return response.json();
  };
  const doc=createDocument(true);
  async function upload(name,source){
    const data=execFileSync(process.env.YUKII_FFMPEG,['-v','error','-f','lavfi','-i',source,
      '-threads','1','-c:v','libx264','-pix_fmt','yuv420p','-bf','0','-f','mp4',
      '-movflags','frag_keyframe+empty_moov','pipe:1'],{windowsHide:true,timeout:20000});
    return post('assets',data,{'Content-Type':'video/mp4','X-File-Name':name+'.mp4'});
  }
  const original=await upload('source','testsrc2=s=320x180:r=24:d=5');
  const other=await upload('preview','testsrc2=s=320x180:r=24:d=2,hue=h=153');
  const short=await upload('short','testsrc2=s=320x180:r=24:d=1,hue=s=0');
  doc.assets=[original,other,short];
  const versions=doc.assets.map((item,i)=>({...item,params:{seed:17+i,fps:24,steps:8,motion_bucket_id:80}}));
  const gen=addNode(doc,'gen',0,0,{video:true,versions});
  const result=addNode(doc,'result',390,0,{pinned:other.id});
  connect(doc,gen,result);
  async function still(color){
    const data=execFileSync(process.env.YUKII_FFMPEG,['-v','error','-f','lavfi','-i','color='+color+':s=80x80',
      '-threads','1','-frames:v','1','-vcodec','png','-f','image2pipe','pipe:1'],{windowsHide:true,timeout:10000});
    return post('assets',data,{'Content-Type':'image/png','X-File-Name':color+'.png'});
  }
  const a=await still('red'),b=await still('yellow');
  doc.assets.push(a,b);
  const stillGen=addNode(doc,'gen',0,850,{versions:[a,b].map((v,i)=>({...v,params:{seed:i,steps:7}}))});
  const image=addNode(doc,'result',390,850);
  connect(doc,stillGen,image);
  const base={assetId:original.id,url:original.url,name:original.name,kind:'video',
    sourceDuration:5,originNodeId:result.id,duration:2};
  doc.timeline={width:640,height:360,fps:24,audio:[],clips:[
    {...base,id:'one',start:1.5,speed:1.5},
    {...base,id:'two',start:.5,speed:.5},
    {id:'still',originNodeId:image.id,kind:'image',assetId:a.id,url:a.url,name:a.name,start:0,duration:2}
  ]};
  const {id}=await post('projects',{title:'Clip review',document:doc});
  return {id,original,other,short,a,b};
}

(async()=>{
  const baseURL=process.env.YUKII_URL;
  assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(baseURL)&&new URL(baseURL).port!=='7821');
  const browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-gpu']});
  const page=await browser.newPage({baseURL,viewport:{width:1400,height:900}});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(8000);
  const shot=async name=>{
    if(process.env.YUKII_CUT_SHOTS)await page.screenshot({path:'.local/cut-'+name+'.png'});
  };
  const dialog=page.locator('#takeReview');
  const ui=key=>dialog.locator('.tk-'+key);
  const card=item=>dialog.locator('.tk-card[data-id="'+item.id+'"]');
  try{
    const {id,other,original,short,a,b}=await createScene(page);
    await page.goto('/?project='+id+'&timeline=1',{waitUntil:'networkidle'});
    const save=async()=>{
      await page.click('#saved');
      await page.waitForFunction(()=>document.querySelector('#saved').textContent==='本机已保存');
      return (await (await page.request.get('/api/projects/'+id)).json()).document;
    };
    const before=await save();
    const open=async()=>{
      await page.click('.tl-visual .tl-clip[data-id=two]');
      await page.click('.tl-takes');
      await dialog.waitFor();
    };
    const seek=async(key,at)=>{
      await page.keyboard.press(key);
      assert.equal(await ui('seek').inputValue(),String(at));
    };
    async function shown(item){
      await page.waitForFunction(url=>[...document.querySelectorAll('#takeReview .tl-picture video')]
        .some(v=>v.getClientRects().length&&v.currentSrc.endsWith(url)&&!v.seeking&&v.readyState>=2&&
          Math.abs(v.currentTime-1)<.01&&v.playbackRate===.5),item.url);
      assert.equal(await ui('seek').inputValue(),'72');
      assert.equal(await ui('apply').isDisabled(),item===original);
      assert.equal(await card(other).getAttribute('aria-pressed'),'true');
    }
    await open();
    assert.match(await ui('count').textContent(),/片段 2 .*0\.5×/);
    assert.match(await ui('need').textContent(),/1\.5 秒/);
    await card(short).locator('.tk-short').waitFor();
    assert.match(await card(short).innerText(),/短 0\.5 秒/);
    await page.keyboard.press('ArrowUp');
    await dialog.locator('.tk-apply:enabled').waitFor();
    await seek('End',95);
    await seek('Shift+ArrowLeft',71);
    await seek('Home',48);
    await seek('Shift+ArrowRight',72);
    await shown(other);
    await shot('desktop');
    await page.keyboard.down('a');
    await shown(original);
    await page.keyboard.down('a');
    await shown(original);
    await page.keyboard.up('a');
    await shown(other);
    await ui('original').hover();
    await page.mouse.down();
    await shown(original);
    await page.waitForTimeout(280);
    await page.mouse.up();
    await shown(other);
    await ui('original').click();
    await shown(original);
    await ui('original').click();
    await shown(other);
    await page.keyboard.down('a');
    await page.evaluate(()=>window.dispatchEvent(new Event('blur')));
    await shown(other);
    await page.keyboard.up('a');
    await ui('all').click();
    assert.match(await ui('need').innerText(),/4\.5 秒/);
    assert.match(await card(other).innerText(),/短 2\.5 秒/);
    assert.match(await ui('note').innerText(),/4\.5.*2/);
    assert.ok(await ui('apply').isDisabled());
    await page.waitForFunction(url=>[...document.querySelectorAll('#takeReview .tl-picture video')]
      .some(v=>v.currentSrc.endsWith(url)&&v.readyState>=2&&!v.seeking),original.url);
    await shot('blocked');
    await ui('single').click();
    await shown(other);
    assert.ok(!await card(other).locator('.tk-short').count());
    for(const [width,height] of [[390,820],[640,360],[320,568],[480,360]]){
      await page.setViewportSize({width,height});
      await ui('original').click();
      await shown(original);
      await ui('original').click();
      await shown(other);
      await shot(String(width));
      assert.ok(await dialog.evaluate(d=>{
        const bounds=d.getBoundingClientRect();
        return ['.tk-apply','.tk-original','.tk-mount','.tk-play'].every(cls=>{
          const r=d.querySelector(cls).getBoundingClientRect();
          return r.width>10&&r.height>10&&r.left>=bounds.left&&r.right<=bounds.right&&r.bottom<=bounds.bottom;
        });
      }),'Unexpected dialog overflow at '+width);
    }
    await page.keyboard.down('a');
    await page.keyboard.press('Escape');
    await dialog.waitFor({state:'detached'});
    await page.keyboard.up('a');
    await page.setViewportSize({width:1400,height:900});
    assert.deepEqual((await save()).timeline,before.timeline);
    await open();
    await card(other).click();
    await ui('apply').click();
    const edited=await save();
    assert.deepEqual(edited.timeline.clips[0],before.timeline.clips[0]);
    assert.equal(edited.timeline.clips[1].url,other.url);
    assert.deepEqual(edited.nodes,before.nodes);
    await page.click('#undo');
    assert.deepEqual((await save()).timeline,before.timeline);
    await page.click('.tl-visual .tl-clip[data-id=still]');
    await page.click('.tl-takes');
    assert.match(await ui('need').textContent(),/图片/);
    assert.equal(await ui('length').count(),0);
    await card(b).click();
    await dialog.locator('.tk-apply:enabled').waitFor();
    const visible=item=>page.waitForFunction(url=>[...document.querySelectorAll('#takeReview .tl-picture img')]
      .some(img=>img.getClientRects().length&&img.currentSrc.endsWith(url)&&img.naturalWidth),item.url);
    await visible(b);
    await page.keyboard.down('a');
    await visible(a);
    await page.keyboard.up('a');
    await visible(b);
    await ui('cancel').click();
    assert.ok(await page.locator('.tl-takes').evaluate(el=>el===document.activeElement));
    assert.deepEqual((await save()).timeline,before.timeline);
    assert.deepEqual(errors,[]);
    console.log('PASS source duration, scoped preview, key and pointer A/B, focus loss, narrow UI, cancel, apply and undo');
  }catch(e){
    await shot('error');
    console.error(errors);
    throw e;
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
