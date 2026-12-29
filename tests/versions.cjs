/** Isolated picker tests. Serve source modules from disk and create synthetic previews in memory. */
const assert=require('node:assert/strict');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {chromium}=require('playwright');

async function setup(page){
  await page.route('**/*',route=>{
    const {origin,pathname}=new URL(route.request().url());
    if(origin!=='http://localhost')return route.abort();
    if(pathname==='/')return route.fulfill({
      contentType:'text/html',
      body:'<!doctype html><meta charset="utf-8">'+
        '<link rel="stylesheet" href="/studio.css"><link rel="stylesheet" href="/library.css">'+
        '<link rel="stylesheet" href="/versions.css"><button id="open">选择版本</button>'
    });
    if(!/^\/(?:studio\.css|graph\.js|(?:versions|library)\.(?:css|js))$/.test(pathname))return route.abort();
    return route.fulfill({path:path.join(__dirname,'..','web',pathname.slice(1))});
  });
  await page.goto('http://localhost/');
  await page.evaluate(async()=>{
    const {openVersions}=await import('/versions.js');
    const canvas=document.createElement('canvas');
    canvas.width=160;canvas.height=120;
    const ctx=canvas.getContext('2d');
    const colors=['#ce715d','#82537c','#5380ac','#218275'];
    const items=colors.map((color,i)=>{
      ctx.fillStyle=color;ctx.fillRect(0,0,160,120);
      ctx.fillStyle='#fff8';ctx.fillRect(30+i*10,25,45,60);
      const params={seed:i,steps:4,width:160,height:120,prompt:i===1?'<img src=x>\n原样显示':'镜头 '+(i+1)};
      return Object.freeze({id:'i'+i,kind:'image',name:'原始素材 '+(i+1),
        meta:'Seed '+i,url:canvas.toDataURL(),params:Object.freeze(params)});
    });
    const actions=[],messages=[];
    window.f={items,actions,messages,canvas,config:{items,current:'i2',pinned:true}};
    document.querySelector('#open').onclick=()=>openVersions({
      ...f.config,choose:id=>actions.push(['choose',id]),append:id=>actions.push(['append',id]),
      notify:msg=>messages.push(msg)
    });
  });
}

async function videoFixture(){
  const ctx=f.canvas.getContext('2d');
  const stream=f.canvas.captureStream(12);
  const recorder=new MediaRecorder(stream,{mimeType:'video/webm;codecs=vp8'});
  const result=new Promise((resolve,reject)=>{
    recorder.ondataavailable=e=>resolve(URL.createObjectURL(e.data));
    recorder.onerror=e=>reject(e.error);
  });
  recorder.start();
  for(const color of ['#1f675c','#273755','#824738']){
    ctx.fillStyle=color;
    ctx.fillRect(0,0,160,120);
    await new Promise(resolve=>setTimeout(resolve,120));
  }
  recorder.stop();
  const url=await result;
  stream.getTracks().forEach(t=>t.stop());
  f.config={items:[
    f.items[1],{kind:'video',id:'movie',url,name:'参考片',params:{seed:42,fps:7}},
    {kind:'video',id:'partial',url,name:'中间版本',params:Object.freeze({seed:2147483647,fps:5,segments:3})},
    {kind:'video',id:'full',url,name:'完整版本',params:Object.freeze({seed:2147483646,segments:4})},
  ],current:'movie',pinned:true};
}

// Each 14-frame take has a different colour channel, with increasing intensity
// on each frame. Read the decoded pixels to catch off-by-one seeks.
function trialMovie(fps,channel){
  const input=Buffer.alloc(32*32*3*14);
  for(let i=0;i<14;i++)for(let j=0;j<1024;j++)input[(i*1024+j)*3+channel]=(i+1)*14;
  return execFileSync(process.env.YUKII_FFMPEG||'ffmpeg',[
    '-v','error','-f','rawvideo','-pixel_format','rgb24','-video_size','32x32','-framerate',String(fps),
    '-i','pipe:0','-threads','1','-c:v','libx264','-g','1','-crf','10','-pix_fmt','yuv420p',
    '-movflags','empty_moov+frag_keyframe','-f','mp4','pipe:1'
  ],{input,windowsHide:true}).toString('base64');
}

(async()=>{
  const browser=await chromium.launch({channel:'chrome',headless:true,args:[
    '--disable-gpu','--disable-accelerated-video-decode','--disable-accelerated-video-encode'
  ]});
  try{
    const page=await browser.newPage({viewport:{width:1280,height:820}});
    page.setDefaultTimeout(6000);
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await setup(page);
    const picker=page.locator('#versionPicker');
    const select=id=>picker.locator('[data-id="'+id+'"] .vp-select');
    const mark=id=>picker.locator('[data-id="'+id+'"] .vp-mark');
    const open=async()=>{await page.click('#open');await picker.waitFor();};
    const dismissed=async()=>{
      await picker.waitFor({state:'detached'});
      assert.equal(await page.evaluate(()=>document.activeElement.id),'open');
    };
    const actions=()=>page.evaluate(()=>f.actions);
    await open();
    assert.equal(await picker.locator('.vp-card').count(),4);
    assert.equal(await select('i2').getAttribute('aria-pressed'),'true');
    assert.deepEqual(await picker.locator('.vp-info strong').allTextContents(),['V04','V03','V02','V01']);
    await select('i1').click();
    assert.equal(await picker.locator('.vp-prompt').textContent(),'<img src=x>\n原样显示');
    assert.equal(await picker.locator('.vp-prompt img').count(),0);
    assert.match(await picker.locator('.vp-meta').innerText(),/Seed 1/);
    await select('i1').press('End');
    assert.equal(await select('i0').getAttribute('aria-pressed'),'true');
    assert.match(await picker.locator('.vp-meta').innerText(),/Seed 0/);
    await mark('i0').click();
    assert.ok(await picker.locator('.vp-compare').isDisabled());
    await mark('i3').click();
    await picker.locator('.vp-compare').click();
    const comparison=page.locator('#mediaCompare');
    assert.deepEqual(await comparison.locator('.mc-label strong').allTextContents(),['原始素材 1','原始素材 4']);
    await page.keyboard.press('Escape');
    await comparison.waitFor({state:'detached'});
    assert.ok(await picker.isVisible());
    await mark('i0').click();
    assert.equal(await mark('i3').textContent(),'A');
    await mark('i2').click();
    assert.equal(await mark('i2').textContent(),'B');
    assert.deepEqual(await actions(),[]);
    for(const [width,height] of [[320,640],[375,720],[740,780],[800,380],[1280,860]]){
      await page.setViewportSize({width,height});
      const fits=await picker.evaluate(el=>[el,...el.querySelectorAll('.vp-body,.vp-gallery,.vp-footer,.vp-header,.vp-grid')]
        .every(part=>part.scrollWidth<=part.clientWidth+1));
      assert.ok(fits,'horizontal overflow at '+width+'px');
      const button=await picker.locator('.vp-pin').boundingBox();
      assert.ok(button.y>=0&&button.y+button.height<=height);
    }
    await page.keyboard.press('Escape');
    await dismissed();
    assert.deepEqual(await actions(),[]);
    await open();
    await select('i0').click();
    await picker.locator('.vp-pin').click();
    await dismissed();
    await open();
    await picker.locator('.vp-follow').click();
    await dismissed();
    await open();
    await select('i1').click();
    await picker.locator('.vp-append').click();
    await dismissed();
    assert.deepEqual(await actions(),[['choose','i0'],['choose',null],['append','i1']]);

    await page.evaluate(videoFixture);
    await open();
    await page.waitForFunction(()=>document.querySelector('.vp-stage video')?.videoWidth===160);
    const meta=()=>picker.locator('.vp-meta').innerText();
    assert.match(await meta(),/Seed 42.*1 段.*14 帧.*7 fps.*2 秒/);
    assert.match(await select('partial').innerText(),/3 段/);
    await select('partial').click();
    assert.match(await meta(),/起始 Seed 2147483647.*3 段.*40 帧.*5 fps.*8 秒/);
    assert.equal(await picker.getByLabel('各段种子').innerText(),'各段种子 2147483647 → 0 → 1');
    await select('full').click();
    assert.match(await meta(),/4 段.*53 帧.*7 fps.*7\.57 秒/);
    assert.equal(await picker.getByLabel('各段种子').innerText(),'各段种子 2147483646 → 2147483647 → 0 → 1');
    await page.setViewportSize({width:320,height:640});
    assert.ok(await picker.locator('.vp-summary').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await page.setViewportSize({width:1280,height:860});
    await select('movie').click();
    assert.equal(await picker.getByLabel('各段种子').count(),0);
    assert.match(await meta(),/1 段.*14 帧/);
    assert.doesNotMatch(await meta(),/起始/);
    await page.evaluate(()=>{f.player=document.querySelector('.vp-stage video');});
    assert.equal(await page.evaluate(()=>f.player.muted&&f.player.controls),true);
    await mark('movie').click();
    await mark('i1').click();
    assert.ok(await picker.locator('.vp-compare').isDisabled());
    await select('i1').click();
    assert.ok(await page.evaluate(()=>f.player.paused&&!f.player.hasAttribute('src')));
    await select('movie').click();
    await page.evaluate(()=>{f.player=document.querySelector('.vp-stage video');});
    await picker.locator('.vp-close').click();
    await dismissed();
    assert.ok(await page.evaluate(()=>{
      URL.revokeObjectURL(f.config.items[1].url);
      return f.player.paused&&!f.player.hasAttribute('src');
    }));
    await page.evaluate(clips=>{
      const items=clips.map((base64,i)=>{
        const data=Uint8Array.from(atob(base64),c=>c.charCodeAt(0));
        const url=URL.createObjectURL(new Blob([data],{type:'video/mp4'}));
        const params=i?{fps:10,noise_aug_strength:.07,motion_bucket_id:221}:{};
        return Object.freeze({id:'v'+i,kind:'video',name:'同一种子',url,
          params:Object.freeze({seed:42,steps:11,...params})});
      });
      f.config={items,current:'v0',applyMotion:id=>f.actions.push(['apply',id])};
    },[trialMovie(7,0),trialMovie(10,1)]);
    const compareVideos=async()=>{
      await open();
      await mark('v0').click();await mark('v1').click();
      await picker.locator('.vp-compare').click();
      await comparison.waitFor();
      await page.waitForFunction(()=>[...document.querySelectorAll('.mc-videos video')].every(v=>v.readyState>=2));
    };
    const frames=async(a,b)=>{
      await page.waitForFunction(([a,b])=>[...document.querySelectorAll('.mc-videos video')].every((v,i)=>{
        if(!v.paused||v.seeking||v.readyState<2)return false;
        const ctx=f.canvas.getContext('2d');
        ctx.drawImage(v,0,0);
        return Math.abs(ctx.getImageData(1,1,1,1).data[i]-[a,b][i]*14)<=4;
      }),[a,b]);
      assert.deepEqual(await comparison.locator('.mc-frame').allTextContents(),
        ['第 '+a+' / 14 帧 · 7 fps','第 '+b+' / 14 帧 · 10 fps']);
    };
    await compareVideos();
    assert.match(await select('v0').textContent(),/运动 127.*扰动 0\.02.*7 fps/);
    assert.match(await select('v1').textContent(),/运动 221.*扰动 0\.07.*10 fps/);
    assert.match(await comparison.locator('[data-id="v1"] .mc-motion').innerText(),/运动 221.*扰动 0\.07/);
    await frames(1,1);
    await comparison.locator('.mc-next').click();await frames(1,2);
    await page.keyboard.press('ArrowRight');await frames(2,3);
    await page.keyboard.press('ArrowLeft');await frames(1,2);
    await comparison.locator('.mc-last').click();await frames(10,14);
    await comparison.locator('.mc-first').click();await frames(1,1);
    await comparison.locator('.mc-seek').fill('5');await frames(4,6);
    await comparison.locator('.mc-play').click();
    await page.waitForFunction(()=>[...document.querySelectorAll('.mc-videos video')].every(v=>!v.paused));
    await comparison.locator('.mc-play').click();
    await comparison.locator('.mc-last').click();
    await comparison.locator('.mc-prev').click();await frames(9,13);
    await comparison.locator('.mc-swap').click();await frames(9,13);
    const left=comparison.locator('[data-id="v1"]');
    for(const [width,height] of [[320,640],[390,720],[800,380],[1280,820]]){
      await page.setViewportSize({width,height});
      const fits=await comparison.evaluate(el=>[el,...el.querySelectorAll('.mc-label,.mc-controls,.mc-actions')]
        .every(part=>part.scrollWidth<=part.clientWidth+1));
      assert.ok(fits,'video comparison overflow at '+width+'px');
      assert.ok((await left.boundingBox()).x<(await comparison.locator('[data-id="v0"]').boundingBox()).x);
    }
    await left.locator('.mc-pin').click();
    await dismissed();
    assert.deepEqual((await actions()).at(-1),['choose','v1']);
    await compareVideos();
    await comparison.locator('.mc-swap').click();
    await comparison.locator('[data-id="v0"] .mc-append').click();await dismissed();
    assert.deepEqual((await actions()).at(-1),['append','v0']);
    await open();
    await select('v1').click();
    await picker.locator('.vp-motion-apply').click();await dismissed();
    assert.deepEqual((await actions()).at(-1),['apply','v1']);
    await page.evaluate(()=>f.config.items.forEach(item=>URL.revokeObjectURL(item.url)));
    assert.deepEqual(errors,[]);
    console.log('Version picker previews, comparison, keyboard, actions, responsive layout and video teardown OK');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
