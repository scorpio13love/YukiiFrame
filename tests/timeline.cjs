/**
 * Isolated timeline regression test. Run with node tests/timeline.cjs.
 * Requires Playwright and Chrome. No server, GPU, fixture files or FFmpeg needed.
 */
const {chromium} = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');

async function setup(page) {
  // Give the page a secure localhost origin for crypto.randomUUID; never hit the network.
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'http://localhost') return route.abort();
    if (url.pathname === '/') return route.fulfill({
      contentType:'text/html',
      body:'<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/studio.css">' +
        '<link rel="stylesheet" href="/timeline.css"><script src="/captions.js"></script>' +
        '<link rel="stylesheet" href="/camera.css"><script src="/camera.js"></script>'+
        '<script src="/transitions.js"></script><script src="/timeline.js"></script>' +
        '<body><div id="timeline"></div></body>',
    });
    const file = url.pathname.slice(1);
    if (!['studio.css','timeline.css','timeline.js','captions.js','transitions.js','camera.js','camera.css'].includes(file)) return route.abort();
    return route.fulfill({path:path.join(__dirname,'..','web',file)});
  });
  await page.goto('http://localhost/');
  await page.evaluate(() => {
    function still(id,color) {
      const canvas=document.createElement('canvas');
      canvas.width=canvas.height=12;
      const ctx=canvas.getContext('2d');
      ctx.fillStyle=color;
      ctx.fillRect(0,0,12,12);
      return {kind:'image', id, name:id, url:canvas.toDataURL(), originNodeId:'picture'};
    }
    // Real PCM metadata makes duration checking independent of the OS video codecs.
    function silence(id,seconds) {
      const size=8000*2*seconds;
      const raw=new ArrayBuffer(44+size), view=new DataView(raw);
      function text(offset,s){[...s].forEach((ch,i)=>view.setUint8(offset+i,ch.charCodeAt(0)))}
      text(0,'RIFF');text(8,'WAVEfmt ');text(36,'data');
      for(const [offset,n] of [[4,36+size],[16,16],[24,8000],[28,16000],[40,size]])view.setUint32(offset,n,true);
      for(const [offset,n] of [[20,1],[22,1],[32,2],[34,16]])view.setUint16(offset,n,true);
      const url=URL.createObjectURL(new Blob([raw],{type:'audio/wav'}));
      return {kind:'audio',id,name:id,url,originNodeId:'sound'};
    }
    window.fixture={
      changes:[],messages:[],located:[],exports:[],requests:[],key:{},
      sources:{picture:still('v1','#4fb'),sound:silence('original',3)},
      next:still('v2','#35d'),short:silence('short',1),long:silence('long',4),
    };
    const f=window.fixture;
    window.fetch=async (url,init) => {
      f.requests.push({url,method:init.method,headers:init.headers,body:JSON.parse(init.body)});
      return new Promise(resolve=>{
        f.finish=warning=>resolve(Response.json({status:'done',url:'/fixture.mp4',warning}));
      });
    };
    f.options={
      host:document.getElementById('timeline'),
      change:doc=>f.changes.push(doc), notify:msg=>f.messages.push(msg),
      resolve:id=>f.sources[id]||null, locate:id=>f.located.push(id),
      projectKey:()=>f.key, onExport:(url,snapshot)=>f.exports.push({url,snapshot}),
    };
    f.editor=window.createTimeline(f.options);
    f.editor.load(null);
    f.editor.add(f.sources.picture);
    f.editor.add(f.sources.picture);
  });
}

async function checkVersions(page) {
  const latest=()=>page.evaluate(()=>fixture.changes.at(-1));
  const source=name=>page.evaluate(name=>{
    fixture.sources.picture=fixture[name];
    fixture.editor.refreshSources();
  },name);
  const before=await latest();
  await page.click('.tl-locate');
  assert.deepEqual(await page.evaluate(()=>fixture.located),['picture']);
  await source(null);
  assert.equal(await page.locator('.tl-locate').count(),0);
  assert.equal(await page.locator('.tl-visual .tl-clip').count(),2);
  assert.deepEqual(await latest(),before,'deleting a node must not change existing clips');

  await source('short');
  await page.click('.tl-swap');
  assert.match(await page.evaluate(()=>fixture.messages.at(-1)),/类型/);
  await source('next');
  assert.equal(await page.evaluate(()=>fixture.changes.length),2,'refresh must not save edits');
  assert.equal(await page.locator('.tl-new').count(),2);
  await page.click('.tl-swap');
  await page.locator('.tl-swap').waitFor({state:'detached'});
  const expected=structuredClone(before);
  const {url,id,name}=await page.evaluate(()=>fixture.next);
  Object.assign(expected.clips[1],{url,assetId:id,name});
  assert.deepEqual(await latest(),expected,'only the selected instance should switch versions');
  assert.equal(await page.locator('.tl-new').count(),1);

  await page.evaluate(async()=>{
    await fixture.editor.add(fixture.sources.sound);
    fixture.sources.sound=fixture.short;
    fixture.editor.refreshSources();
  });
  const field=async (label,value)=>{
    const input=page.getByLabel(label);
    await input.fill(value);
    await input.press('Tab');
  };
  await field('时长 (秒)','0.8');
  await field('入点 (秒)','0.5');
  await field('音量 (%)','65');
  const originalAudio=await latest();
  assert.equal(originalAudio.audio[0].volume,0.65);
  await page.click('.tl-swap');
  await page.waitForFunction(()=>fixture.messages.at(-1)?.includes('新版只有'));
  assert.deepEqual(await latest(),originalAudio,'duration must cover in-point plus clip length');

  await page.evaluate(()=>{
    fixture.sources.sound=fixture.long;
    fixture.editor.refreshSources();
  });
  await page.click('.tl-swap');
  await page.locator('.tl-swap').waitFor({state:'detached'});
  const sound=await page.evaluate(()=>fixture.long);
  Object.assign(originalAudio.audio[0],{
    assetId:sound.id,url:sound.url,name:sound.name,sourceDuration:4,
  });
  assert.deepEqual(await latest(),originalAudio,'replacement must preserve timing, order, clip identity and mix');
}

async function checkLayout(page) {
  for (const width of [320,390,420,421,510,511,640,650,651,768,780,781,800,801,900,901,1200]) {
    await page.setViewportSize({width,height:720});
    const overlaps=await page.evaluate(()=>{
      const selectors='.tl-top button,.tl-top select,.tl-top time,.tl-counter,.tl-top a,.tl-props button,.tl-props label,.tl-speed,.tl-transition,.tl-transition-duration';
      const boxes=Array.from(document.querySelectorAll(selectors),el=>({
        el,name:el.title||el.className||el.textContent, rect:el.getBoundingClientRect(),
      })).filter(box=>box.rect.width>0);
      const result=[];
      const props=document.querySelector('.tl-props');
      if(props.scrollWidth>props.clientWidth+1||props.scrollHeight>props.clientHeight+1)result.push('properties overflow');
      const fit=document.querySelector('.tl-fit');
      if(fit){
        const field=fit.parentElement.getBoundingClientRect(), control=fit.getBoundingClientRect();
        if(control.left<field.left-1||control.right>field.right+1)result.push('fit overflow');
      }
      for(const [index,{el,name,rect:a}] of boxes.entries()){
        if(a.left<0||a.right>innerWidth+1||a.bottom>innerHeight+1)result.push(name);
        for(const {el:child,name:other,rect:b} of boxes.slice(index+1)){
          // The playhead button owns two text rows. Check containment as
          // well as the overlap of the two rows and all sibling controls.
          if(el.contains(child)){
            if(b.left<a.left-1||b.right>a.right+1||b.top<a.top-1||b.bottom>a.bottom+1)
              result.push([name,other,'overflow']);
            continue;
          }
          if(a.left<b.right-1&&a.right>b.left+1&&a.top<b.bottom-1&&a.bottom>b.top+1){
            result.push([name,other]);
          }
        }
      }
      return result;
    });
    assert.deepEqual(overlaps,[],`overlapping timeline controls at ${width}px`);
  }
}

async function checkExports(page) {
  // Keep the handler promise so both success and discarded responses are deterministic.
  const submit=()=>page.evaluate(()=>{
    fixture.saving=document.querySelector('[data-action=export]').onclick();
  });
  const finish=()=>page.evaluate(async()=>{fixture.finish();await fixture.saving});
  await submit();
  const request=await page.evaluate(()=>fixture.requests[0]);
  assert.equal(request.url,'/api/exports');
  assert.equal(request.method,'POST');
  assert.deepEqual(request.headers,{'Content-Type':'application/json'});
  await page.selectOption('.tl-fps','30');
  await page.evaluate(()=>fixture.editor.load(fixture.changes.at(-1)));
  await finish();
  const exports=await page.evaluate(()=>fixture.exports);
  assert.deepEqual(exports,[{url:'/fixture.mp4',snapshot:request.body}]);
  assert.notEqual(request.body.fps,await page.evaluate(()=>fixture.changes.at(-1).fps));
  assert.ok(await page.locator('.tl-download').isVisible());
  await page.locator('.tl-audio .tl-clip').first().click();
  await checkLayout(page);

  await submit();
  await page.evaluate(()=>{fixture.key={};fixture.editor.load(null)});
  await finish();
  assert.deepEqual(await page.evaluate(()=>fixture.exports),exports,'late exports must not leak into the next project');
  assert.equal(await page.locator('.tl-clip').count(),0);
  assert.ok(await page.locator('.tl-download').isHidden());
}

async function checkExportHook(page) {
  const id='a'.repeat(32);
  const button=page.locator('[data-action=export]');
  const submit=()=>page.evaluate(()=>{
    fixture.saving=document.querySelector('[data-action=export]').onclick();
  });
  const requestCount=()=>page.evaluate(()=>fixture.requests.length);
  const prior=await requestCount();
  await page.evaluate(()=>{
    const f=fixture;
    f.editor.add(f.next);
    f.options.beforeExport=()=>new Promise((resolve,reject)=>{f.release=resolve;f.fail=reject});
    f.options.onExport=(url,snapshot,projectId,warning)=>f.exports.push({url,snapshot,projectId,warning});
  });
  await submit();
  assert.ok(await button.isDisabled());
  await page.selectOption('.tl-fps','25');
  assert.equal(await requestCount(),prior,'wait for the project ID before POST');
  await page.evaluate(id=>fixture.release(id),id);
  const sent=await page.evaluate(()=>fixture.requests.at(-1));
  assert.equal(sent.headers['X-Yukii-Project'],id);
  assert.equal(sent.body.fps,24,'use the sequence captured before waiting for the save');
  await page.evaluate(async()=>{fixture.finish('成片记录写入失败');await fixture.saving});
  assert.match(await page.evaluate(()=>fixture.messages.at(-1)),/成片记录写入失败/);
  assert.deepEqual(await page.evaluate(()=>fixture.exports.at(-1)),
    {url:'/fixture.mp4',snapshot:sent.body,projectId:id,warning:'成片记录写入失败'});

  await submit();
  await page.evaluate(async()=>{fixture.fail(Error('存档失败'));await fixture.saving});
  assert.equal(await page.evaluate(()=>fixture.messages.at(-1)),'存档失败');
  assert.ok(await button.isEnabled());
  assert.equal(await requestCount(),prior+1,'failed saves must prevent submission');

  await submit();
  await page.evaluate(id=>{
    const f=fixture;
    f.key={};f.editor.load(null);f.release(id);
  },id);
  assert.equal(await requestCount(),prior+1,'do not POST if another project opened while saving');
  await page.evaluate(async()=>{await fixture.saving;delete fixture.options.beforeExport});
  assert.ok(await button.isDisabled());
}

async function checkMoveSnapping(page){
  await setup(page);
  await page.evaluate(async()=>{
    const f=fixture;
    await f.editor.add(f.sources.sound);
    f.base=structuredClone(f.changes.at(-1));
    f.base.fps=24;
    f.base.audio[0].at=0;
    f.base.clips.forEach(c=>c.duration=2);
  });
  const audio=page.locator('.tl-audio .tl-clip');
  const guide=page.locator('.tl-snap-guide'),tip=page.locator('.tl-trim-tip');
  const count=()=>page.evaluate(()=>fixture.changes.length);
  const latest=()=>page.evaluate(()=>fixture.changes.at(-1).audio[0]);
  async function begin(seconds,extra,zoom=false){
    await page.evaluate(()=>fixture.editor.load(structuredClone(fixture.base)));
    if(zoom)await page.click('[data-action=zoomIn]');
    const box=await audio.boundingBox();
    const scale=await page.locator('.tl-ruler span').nth(1).evaluate(
      el=>parseFloat(el.style.left)/parseFloat(el.textContent));
    const x=box.x+box.width/2,y=box.y+box.height/2;
    await page.mouse.move(x,y);await page.mouse.down();
    await page.mouse.move(x+seconds*scale+extra,y,{steps:6});
    return scale;
  }
  const before=await count();
  const scale=await begin(2,5);
  assert.equal(await count(),before);
  assert.match(await tip.innerText(),/起点对齐第 49 帧/);
  const near=(a,b)=>assert.ok(Math.abs(a-b)<.02,a+' should be near '+b);
  near((await guide.boundingBox()).x,(await audio.boundingBox()).x);
  await page.keyboard.down('Alt');
  assert.equal(await guide.count(),0);
  assert.match(await tip.innerText(),/自由拖动/);
  await page.keyboard.up('Alt');
  assert.equal(await guide.count(),1);
  await page.mouse.up();
  assert.equal(await count(),before+1);
  assert.equal((await latest()).at,2);
  assert.equal(await guide.count(),0);
  assert.equal(await tip.count(),0);
  await begin(2,5);
  await page.keyboard.down('Alt');
  await page.mouse.up();await page.keyboard.up('Alt');
  assert.ok(Math.abs((await latest()).at-(2+5/scale))<.001);
  await begin(1,-4); // Three-second audio ends at the four-second picture boundary.
  assert.match(await tip.innerText(),/终点对齐片尾/);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  assert.equal(await count(),before+2);
  assert.equal(await guide.count(),0);
  assert.equal(await tip.count(),0);
  await begin(1,-4);
  await page.mouse.up();
  assert.equal((await latest()).at,1);
  assert.equal((await latest()).duration,3);
  const zoomed=await begin(2,8,true);
  assert.ok(zoomed>scale);
  assert.equal(await guide.count(),0);
  await page.mouse.up();
  assert.ok(Math.abs((await latest()).at-(2+8/zoomed))<.001);
  // At low zoom even a few pixels can exceed the three-frame attraction range.
  await page.evaluate(()=>{fixture.base.clips[1].duration=58;});
  const wide=await begin(2,5);
  assert.ok(5/wide>3/24);
  assert.equal(await guide.count(),0);
  await page.mouse.up();
  assert.ok(Math.abs((await latest()).at-(2+5/wide))<.001);
  // The rendered cut is at frame index 31, even though the raw clip is 1.02 s.
  await page.evaluate(()=>{
    fixture.base.fps=30;
    fixture.base.clips[0].duration=1.02;
    fixture.base.clips[1].duration=2;
  });
  await begin(31/30,3);
  assert.match(await tip.innerText(),/起点对齐第 32 帧/);
  await page.mouse.up();
  assert.equal((await latest()).at,1.033333);
}

async function checkFitAll(page){
  // Include the independent soundtrack tail even if it ends after the picture.
  await page.evaluate(()=>{
    const doc=structuredClone(fixture.base);
    doc.audio[0].at=15;
    fixture.editor.load(doc);
  });
  const before=await page.evaluate(()=>fixture.changes.length);
  const fit=page.getByRole('button',{name:'适应全片'});
  const track=page.locator('.tl-scroll');
  const end=page.locator('.tl-audio .tl-clip').first();
  await track.press('Shift+ArrowRight');
  const cursor=await page.locator('.tl-counter').textContent();
  await page.click('[data-action=zoomIn]');
  await track.evaluate(el=>el.scrollLeft=el.scrollWidth);
  assert.ok(await track.evaluate(el=>el.scrollLeft>0));
  await fit.click();
  for(const width of [1366,1920,768]){
    await page.setViewportSize({width,height:768});
    await page.waitForFunction(()=>{
      const viewport=document.querySelector('.tl-scroll');
      const edge=document.querySelector('.tl-audio .tl-clip').getBoundingClientRect().right;
      return !viewport.scrollLeft&&viewport.scrollWidth===viewport.clientWidth&&
        Math.abs(viewport.getBoundingClientRect().right-edge)<30;
    });
    assert.ok(await end.isVisible());
    assert.equal(await fit.getAttribute('aria-pressed'),'true');
    assert.equal(await page.locator('.tl-counter').textContent(),cursor);
    if(width>1100){
      const key=await page.locator('.tl-audio-key').boundingBox();
      assert.ok(Math.abs(key.y-(await end.boundingBox()).y)<2);
    }
  }
  await page.click('[data-action=zoomIn]');
  assert.equal(await fit.getAttribute('aria-pressed'),'false');
  assert.ok(await track.evaluate(el=>el.scrollWidth>el.clientWidth));
  assert.equal(await page.evaluate(()=>fixture.changes.length),before);
}

async function checkTrims(page) {
  // A WAV track in a video element tests time-based visual clips without codecs.
  await page.evaluate(async()=>{
    const f=fixture;
    f.editor.add(f.next);
    await f.editor.add({...f.long,kind:'video',id:'video',duration:4});
    f.editor.add(f.next);
  });
  const latest=()=>page.evaluate(()=>fixture.changes.at(-1));
  const count=()=>page.evaluate(()=>fixture.changes.length);
  const visual=page.locator('.tl-visual .tl-clip');
  const audio=page.locator('.tl-audio .tl-clip').first();
  const tip=page.locator('.tl-trim-tip');
  const close=(a,b)=>assert.ok(Math.abs(a-b)<.025,`expected ${a} near ${b}`);
  async function drag(clip,side,seconds,{cancel,save=true}={}){
    const before=await count();
    const grip=side?clip.locator('[data-trim="'+side+'"]'):clip;
    await grip.scrollIntoViewIfNeeded();
    const {x,y,width,height}=await grip.boundingBox();
    const px=await page.locator('.tl-ruler span').nth(1).evaluate(
      el=>parseFloat(el.style.left)/parseFloat(el.textContent));
    const start=x+width/2, mid=y+height/2;
    await page.mouse.move(start,mid);
    await page.mouse.down();
    await page.mouse.move(start+seconds*px,mid,{steps:8});
    assert.equal(await count(),before,'drag previews must not write to history');
    if(side)assert.match(await tip.innerText(),/时长 \d+\.\d{3} 秒/);
    if(cancel)await cancel();
    await page.mouse.up();
    assert.equal(await tip.count(),0);
    assert.equal(await count(),before+(save&&!cancel?1:0),'only edits commit a single change');
    return latest();
  }
  const initial=await latest();
  const first=visual.first(), second=visual.nth(1);
  await drag(first,'right',-1,{cancel:()=>page.keyboard.press('Escape')});
  assert.ok(await first.isVisible(),'Escape cancels the edit, leaving the timeline open');
  await drag(first,'left',1,{cancel:()=>page.evaluate(()=>window.dispatchEvent(new Event('blur')))});
  await page.evaluate(()=>document.addEventListener('pointerdown',e=>fixture.pointer=e.pointerId,{once:true}));
  await drag(first,'right',-1,{cancel:()=>page.evaluate(()=>{
    document.querySelector('.tl-strip').dispatchEvent(new PointerEvent('pointercancel',{pointerId:fixture.pointer}));
  })});
  assert.deepEqual(await latest(),initial);
  const image=await drag(first,'left',.6);
  close(image.clips[0].duration,2.4);
  assert.equal(image.clips[0].start,0);
  const cropped=await drag(second,'left',.8);
  close(cropped.clips[1].start,.8);
  close(cropped.clips[1].duration,3.2);
  close(cropped.clips[1].start+cropped.clips[1].duration,4);
  assert.deepEqual(cropped.clips[2],initial.clips[2]);
  const positions=await visual.evaluateAll(els=>els.map(el=>el.getBoundingClientRect()));
  close(positions[1].right+2,positions[2].left);
  await drag(second,'right',.5,{save:false});
  const tail=await drag(second,'right',-.6);
  close(tail.clips[1].duration,2.6);
  const whole=await drag(second,'left',-1.2);
  assert.equal(whole.clips[1].start,0);
  close(whole.clips[1].duration,3.4);

  await first.click();
  await page.evaluate(()=>fixture.editor.add(fixture.long));
  const entry=(await latest()).audio[0];
  const short=(await drag(audio,'left',.8)).audio[0];
  close(short.at,entry.at+.8);
  close(short.start,.8);
  close(short.duration+short.at,entry.duration+entry.at);
  close((await drag(audio,'right',-.5)).audio[0].duration,2.7);
  const restored=(await drag(audio,'right',1)).audio[0];
  close(restored.duration+restored.start,4);
  assert.equal(restored.at,short.at);
  const position=page.getByLabel('位置 (秒)');
  await position.fill('0.2');
  await position.press('Tab');
  const bounded=(await drag(audio,'left',-.6)).audio[0];
  assert.equal(bounded.at,0);
  close(bounded.start,.6);
  close(bounded.duration,3.4);
  const moved=(await drag(audio,null,1)).audio[0];
  close(moved.at,1);
  assert.equal(moved.start,bounded.start);
  assert.equal(moved.duration,bounded.duration);
  assert.equal((await drag(audio,'left',4)).audio[0].duration,.05);

  const tiny=await drag(second,'right',-4);
  assert.equal(tiny.clips[1].duration,.05);
  assert.equal(await second.locator('.tl-handle').first().isVisible(),false);
  const reordered=await drag(second,null,-1);
  assert.equal(reordered.clips[0].id,tiny.clips[1].id);
  await page.getByLabel('时长 (秒)').fill('1');
  await page.getByLabel('时长 (秒)').press('Tab');
  assert.equal((await latest()).clips[0].duration,1);

  await page.evaluate(()=>{
    const {clips}=fixture.changes.at(-1);
    fixture.editor.load({clips:[{...clips[1],duration:598}]});
  });
  assert.equal((await drag(first,'right',9)).clips[0].duration,600);
  await drag(first,'right',9,{save:false});
  await drag(first,'left',12,{cancel:()=>page.evaluate(()=>{
    fixture.key={};fixture.editor.load(null);
  })});
  assert.equal(await visual.count(),0,'project changes discard any in-flight trim');
}

async function checkFit(page) {
  const visual=page.locator('.tl-visual .tl-clip');
  const fit=page.getByLabel('画面适配');
  const latest=()=>page.evaluate(()=>fixture.changes.at(-1));
  const framing=kind=>page.locator('.tl-frame '+kind).evaluate(el=>{
    const style=getComputedStyle(el);
    return [style.objectFit,style.objectPosition];
  });
  await page.evaluate(()=>{
    const f=fixture;
    f.editor.add(f.next);
    f.editor.add(f.next);
  });
  const original=await latest();
  assert.ok(original.clips.every(clip=>!Object.hasOwn(clip,'fit')));
  assert.equal(await fit.inputValue(),'contain');
  await fit.selectOption('cover');
  const current=await latest();
  assert.deepEqual(current.clips[0],original.clips[0]);
  assert.deepEqual(current.clips[1],{...original.clips[1],fit:'cover'});
  assert.deepEqual(await framing('img'),['cover','50% 50%']);
  await visual.first().click();
  assert.deepEqual(await framing('img'),['contain','50% 50%']);
  await visual.last().click();
  assert.deepEqual(await framing('img'),['cover','50% 50%']);
  await page.selectOption('.tl-size','720 × 1280');
  assert.deepEqual(await framing('img'),['cover','50% 50%']);
  const box=await page.locator('.tl-frame img').boundingBox();
  assert.ok(Math.abs(box.width/box.height-9/16)<.01);
  await checkLayout(page);
  await page.evaluate(doc=>fixture.editor.load(doc),original);
  await visual.last().click();
  assert.equal(await fit.inputValue(),'contain','undo restores legacy dimensions and default fit');
  assert.deepEqual(await framing('img'),['contain','50% 50%']);

  await page.evaluate(async()=>{
    const f=fixture;
    const video={...f.long,kind:'video',id:'v',duration:2};
    await f.editor.add(video);
    await f.editor.add(video);
  });
  await fit.selectOption('cover');
  assert.deepEqual(await framing('video'),['cover','50% 50%']);
  await visual.nth(2).click();
  assert.deepEqual(await framing('video'),['contain','50% 50%']);
  await visual.last().click();
  assert.deepEqual(await framing('video'),['cover','50% 50%']);
  await page.locator('.tl-mute input').check();
  assert.equal((await latest()).clips.at(-1).fit,'cover');
  await checkLayout(page);
  await page.evaluate(()=>{fixture.saving=document.querySelector('[data-action=export]').onclick()});
  assert.equal(await page.evaluate(()=>fixture.requests.at(-1).body.clips.at(-1).fit),'cover');
  await page.evaluate(async()=>{fixture.finish();await fixture.saving});
  await fit.selectOption('contain');
  assert.equal((await latest()).clips.at(-1).fit,'contain');
  await page.evaluate(()=>fixture.editor.add(fixture.short));
  assert.equal(await fit.count(),0);
  assert.ok(!Object.hasOwn((await latest()).audio[0],'fit'));
}

async function checkFrames(page) {
  const current=page.locator('[data-action=capture]');
  const tail=page.locator('[data-action=continue]');
  const frames=()=>page.evaluate(()=>fixture.frames);
  const visual=page.locator('.tl-visual .tl-clip');
  const middle=visual.nth(1);
  // Reject real audio before substituting an in-memory video decoder. PNG
  // encoding, dimensions, pixels and button interactions use the browser.
  const audioError=await page.evaluate(async()=>{
    try{await YukiiFrames.capture(fixture.short.url,0)}
    catch(err){return err.message}
  });
  assert.match(audioError,/视频/);
  await page.evaluate(()=>{
    const f=fixture;
    f.frames=[];f.released=0;f.created=0;
    f.options.onFrame=async(blob,{clip,time,continueShot,signal})=>{
      const image=await createImageBitmap(blob);
      const canvas=document.createElement('canvas');
      const ctx=canvas.getContext('2d');
      ctx.drawImage(image,0,0);
      if(!signal.aborted)f.frames.push({time,continueShot,clip:clip.id,mime:blob.type,
        size:[image.width,image.height],pixel:[...ctx.getImageData(0,0,1,1).data]});
      image.close();
      clip.start=999; // This must not change the editor's source clip.
    };
    const snapshot=f.changes.at(-1);
    const [first,last,video]=snapshot.clips;
    f.timeline={...snapshot,clips:[first,{...video,start:.75,duration:1.25,sourceDuration:3,fit:'cover'},last]};
    f.editor.load(f.timeline);
    const create=document.createElement.bind(document);
    document.createElement=(tag,...args)=>{
      if(tag!=='video')return create(tag,...args);
      f.created++;
      const decoder=create('canvas');
      decoder.width=decoder.videoWidth=32;decoder.height=decoder.videoHeight=18;
      decoder.readyState=2;decoder.duration=4;
      const ctx=decoder.getContext('2d');
      ctx.fillStyle='#123456';ctx.fillRect(0,0,32,18);
      decoder.load=()=>f.released++;
      Object.defineProperty(decoder,'src',{set:()=>queueMicrotask(()=>decoder.onloadedmetadata?.())});
      Object.defineProperty(decoder,'currentTime',{set:()=>{
        const seek=()=>decoder.onseeked?.();
        if(f.hold)f.releaseFrame=seek;
        else queueMicrotask(seek);
      }});
      return decoder;
    };
  });
  await visual.first().click();
  assert.equal(await current.count(),0);
  await page.locator('.tl-audio .tl-clip').first().click();
  assert.equal(await tail.count(),0);
  await middle.click();
  await checkLayout(page);
  const before=await page.evaluate(()=>fixture.changes.length);
  const source=await page.locator('.tl-frame video').evaluate(el=>el.currentTime);
  await current.click();
  await page.waitForFunction(()=>fixture.frames.length===1);
  const [still]=await frames();
  assert.equal(still.mime,'image/png');
  assert.deepEqual(still.size,[32,18]);
  assert.deepEqual(still.pixel,[18,52,86,255]);
  assert.equal(still.continueShot,false);
  assert.ok(Math.abs(still.time-1.375)<.04);
  assert.ok(Math.abs(still.time-source)<.001);
  await page.click('[data-action=first]');
  assert.ok(await current.isDisabled());
  assert.match(await current.getAttribute('title'),/播放头/);
  assert.ok(await tail.isEnabled());
  await tail.click();
  await page.waitForFunction(()=>fixture.frames.length===2);
  const last=(await frames())[1];
  assert.equal(last.time,1.999);
  assert.equal(last.continueShot,true);
  assert.equal(last.clip,still.clip);
  assert.equal(await page.evaluate(()=>fixture.changes.length),before);
  assert.equal(await page.evaluate(async()=>(await YukiiFrames.capture('blob:test',Infinity)).time),3.999);

  await page.evaluate(()=>{fixture.hold=true});
  await tail.click();
  await tail.click();
  await page.evaluate(()=>fixture.releaseFrame());
  await tail.click();
  await visual.first().click();
  await page.evaluate(()=>fixture.releaseFrame());
  await middle.click();
  await current.click();
  await page.evaluate(()=>{fixture.key={};fixture.editor.load(null);fixture.releaseFrame()});
  assert.equal((await frames()).length,2,'cancel, switching clips and project loads invalidate in-flight captures');
  assert.ok(await page.evaluate(()=>fixture.created===fixture.released));
  await page.evaluate(()=>{delete document.createElement});
}

async function checkFrameSteps(page) {
  const prev=page.getByRole('button',{name:'上一帧',exact:true});
  const next=page.getByRole('button',{name:'下一帧',exact:true});
  const track=page.locator('.tl-scroll');
  const frame=()=>page.locator('.tl-counter').textContent();
  const buttons=async(expected,left,right)=>{
    assert.equal(await frame(),expected+' 帧');
    assert.equal(await prev.isEnabled(),left);
    assert.equal(await next.isEnabled(),right);
  };
  const load=(fps,durations)=>page.evaluate(([fps,durations])=>{
    fixture.editor.load({fps,clips:durations.map((duration,i)=>({
      ...(i?fixture.next:fixture.sources.picture),id:'still-'+i,duration,
    }))});
  },[fps,durations]);
  const count=()=>page.evaluate(()=>fixture.changes.length);
  const initial=await count();
  await load(24,[]);
  await buttons('0 / 0',false,false);
  await load(24,[.05]);
  await buttons('1 / 1',false,false);
  // The encoder rounds half frames to the even integer across the whole sequence.
  await load(20,[.125]);
  await buttons('1 / 2',false,true);
  await load(20,[.175]);
  await buttons('1 / 4',false,true);
  await load(24,[2/3,1/3]);
  await buttons('1 / 24',false,true);
  await page.evaluate(()=>{
    fixture.keys=[];
    document.addEventListener('keydown',fixture.keyHandler=e=>{
      if(e.key.startsWith('Arrow'))fixture.keys.push(e.key);
    });
  });
  await next.click();
  await buttons('2 / 24',true,true);
  await prev.click();
  await page.keyboard.press('Shift+ArrowRight');
  await buttons('11 / 24',true,true);
  for(let i=0;i<6;i++)await page.keyboard.press('ArrowRight');
  await buttons('17 / 24',true,true);
  assert.equal(await page.locator('.tl-frame img').evaluate(el=>el.src===fixture.next.url),true,
    'a microsecond-rounded cut must preview the next clip at its first project frame');
  await next.click({modifiers:['Shift']});
  await buttons('24 / 24',true,false);
  await page.keyboard.press('ArrowRight');
  await buttons('24 / 24',true,false);
  await page.keyboard.press('ArrowLeft');
  await buttons('23 / 24',true,true);
  for(let i=0;i<3;i++)await page.keyboard.press('Shift+ArrowLeft');
  await buttons('1 / 24',false,true);
  assert.deepEqual(await page.evaluate(()=>fixture.keys),[],'stepping must not reach the canvas');
  await page.locator('.tl-ruler').click({position:{x:1,y:6}});
  await page.keyboard.press('ArrowRight');
  await buttons('2 / 24',true,true);
  await page.locator('.tl-visual .tl-clip').first().press('Enter');
  await page.keyboard.press('ArrowRight');
  await buttons('2 / 24',true,true);
  for(const selector of ['.tl-fields input','.tl-fit','.tl-fps','.tl-size']){
    assert.equal(await page.locator(selector).first().evaluate(el=>
      el.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowLeft',cancelable:true,bubbles:true}))),true);
  }
  await track.press('Control+ArrowRight');
  await page.evaluate(()=>{
    document.removeEventListener('keydown',fixture.keyHandler);
    const outside=document.createElement('button');
    document.body.append(outside);
    outside.focus();
    outside.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}));
    outside.remove();
  });
  await buttons('2 / 24',true,true);
  await page.evaluate(()=>{
    for(let i=0;i<9;i++)document.querySelector('[data-action=zoomIn]').click();
  });
  await track.press('Shift+ArrowRight');
  await track.press('Shift+ArrowRight');
  assert.ok(await track.evaluate(el=>{
    const box=el.getBoundingClientRect(), head=el.querySelector('.tl-head').getBoundingClientRect();
    return el.scrollLeft>0&&box.left<=head.left&&head.right<=box.right;
  }),'stepping at high zoom should follow the playhead');
  assert.equal(await count(),initial,'navigation must not write undo history');

  await page.evaluate(()=>{
    fixture.editor.load({fps:30,clips:[{...fixture.long,id:'v',kind:'video',
      start:.5,duration:1.5,speed:2,muted:true,sourceDuration:4}]});
  });
  await page.waitForFunction(()=>document.querySelector('.tl-frame video').readyState>=1);
  await track.press('Shift+ArrowRight');
  await buttons('11 / 45',true,true);
  const source=await page.locator('.tl-frame video').evaluate(el=>el.currentTime);
  assert.ok(Math.abs(source-(.5+2/3))<.001);
  await page.locator('.tl-fps').selectOption('60');
  await buttons('21 / 90',true,true);
  await track.press('ArrowRight');
  await buttons('22 / 90',true,true);
  await page.click('[data-action=play]');
  await page.keyboard.press('ArrowLeft');
  assert.equal(await page.locator('[data-action=play]').getAttribute('aria-label'),'播放');
  assert.equal(await count(),initial+1,'only the fps change should edit the project');
  await load(60,[599,1]);
  await page.locator('.tl-visual .tl-clip').last().press('Enter');
  await buttons('35941 / 36000',true,true);
  await checkLayout(page);
}

async function trimEdge(page,clip,side,seconds){
  const edge=clip.locator('[data-trim="'+side+'"]');
  await edge.scrollIntoViewIfNeeded();
  const {x,y,width,height}=await edge.boundingBox();
  const scale=await page.locator('.tl-ruler span').nth(1).evaluate(
    el=>parseFloat(el.style.left)/parseFloat(el.textContent));
  await page.mouse.move(x+width/2,y+height/2);
  await page.mouse.down();
  await page.mouse.move(x+width/2+seconds*scale,y+height/2,{steps:5});
  await page.mouse.up();
  return page.evaluate(()=>fixture.changes.at(-1));
}

async function checkFades(page){
  const visual=page.locator('.tl-visual .tl-clip').first();
  const audio=page.locator('.tl-audio .tl-clip').first();
  const player=page.locator('.tl-frame video');
  const track=page.locator('.tl-scroll');
  const latest=()=>page.evaluate(()=>fixture.changes.at(-1));
  const close=(x,y)=>assert.ok(Math.abs(x-y)<1e-5,'Expected '+x+' near '+y);
  const set=async(key,value)=>{
    const field=page.locator('.tl-'+key);
    await field.fill(String(value));
    await field.press('Tab');
  };
  const load=(video={},sound={})=>page.evaluate(([video,sound])=>{
    const f=fixture;
    const base={...f.long,originNodeId:'fade',start:0,sourceDuration:4,duration:2};
    f.sources.fade={...base,kind:'video',id:'original'};
    f.editor.load({fps:20,clips:[{...f.sources.fade,assetId:'original',...video}],
      audio:[{...base,id:'voice',originNodeId:null,at:0,...sound}]});
  },[video,sound]);
  await load();
  // A delayed ResizeObserver delivery must not eat the next keyboard action.
  await visual.focus();
  await page.setViewportSize({width:1100,height:720});
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
  assert.ok(await visual.evaluate(el=>el===document.activeElement),'keep focus on the same clip after resize');
  await page.keyboard.press('Enter');
  assert.equal(await page.locator('.tl-volume').inputValue(),'100');
  await page.setViewportSize({width:1200,height:720});
  assert.equal(await page.locator('.tl-fade-in').inputValue(),'0');
  await set('fade-in',1);
  const legacy=await latest();
  for(const c of [legacy.clips[0],legacy.audio[0]]){
    assert.ok(!('volume' in c)&&!('fadeOut' in c),'do not persist untouched defaults');
  }
  await set('fade-out',5);
  await set('volume',40);
  const balanced=(await latest()).clips[0];
  assert.equal(balanced.fadeOut,1,'fade-out must fit the remaining length');
  assert.equal(balanced.volume,.4);
  for(const side of ['start','end']){
    const slope=visual.locator('.tl-fade-'+side);
    assert.equal(await slope.evaluate(e=>e.style.width),'50%');
    assert.equal(await slope.evaluate(e=>getComputedStyle(e).pointerEvents),'none');
  }
  const levels=()=>player.evaluate(el=>[Number(getComputedStyle(el).opacity),el.volume]);
  assert.deepEqual(await levels(),[0,0]);
  await track.press('Shift+ArrowRight');
  assert.deepEqual(await levels(),[.5,.2]);
  await page.locator('.tl-mute input').check();
  assert.deepEqual(await levels(),[.5,0],'mute overrides the track volume, not visual opacity');
  await page.locator('.tl-mute input').uncheck();
  await track.press('Shift+ArrowRight');
  assert.deepEqual(await levels(),[1,.4]);
  await track.press('Shift+ArrowRight');
  assert.deepEqual(await levels(),[.5,.2]);
  await page.evaluate(()=>{
    fixture.sources.fade={...fixture.sources.fade,id:'replacement',duration:4};
    fixture.editor.refreshSources();
  });
  await page.click('.tl-swap');
  await page.locator('.tl-swap').waitFor({state:'detached'});
  const replaced=(await latest()).clips[0];
  assert.deepEqual([replaced.fadeIn,replaced.fadeOut,replaced.volume],[1,1,.4]);
  await checkLayout(page);

  // A final ResizeObserver callback can replace the clip during a key press.
  await audio.click();
  await page.click('[data-action=first]');
  assert.equal(await audio.getAttribute('aria-pressed'),'true');
  await set('fade-in',.75);
  await set('fade-out',.25);
  await set('volume',60);
  await track.press('Shift+ArrowRight');
  const mix=await page.evaluate(()=>{
    const Original=window.Audio;
    window.Audio=class {
      constructor(){fixture.voice=this;this.paused=true;this.currentTime=0}
      pause(){this.paused=true}
      async play(){this.paused=false}
    };
    const play=document.querySelector('[data-action=play]');
    play.click();play.click();
    window.Audio=Original;
    return {...fixture.voice};
  });
  close(mix.volume,.6*mix.currentTime/.75);
  assert.ok(Math.abs(mix.volume-.4)<.01);
  const shorter=(await trimEdge(page,audio,'right',-1.5)).audio[0];
  close(shorter.fadeIn,shorter.duration*.75);
  close(shorter.fadeOut,shorter.duration*.25);
  const head=(await trimEdge(page,visual,'left',.5)).clips[0];
  close(head.fadeIn,head.duration*.5);
  close(head.fadeOut,head.duration*.5);

  await load({fadeIn:.75,fadeOut:.25});
  await visual.press('Enter');
  await page.locator('.tl-speed').selectOption('2');
  assert.equal((await latest()).clips[0].fadeIn,.75,'speed changes leave fades in timeline seconds');
  await page.locator('.tl-speed').selectOption('4');
  const fast=(await latest()).clips[0];
  close(fast.fadeIn,.375);close(fast.fadeOut,.125);
  await page.getByLabel('入点 (秒)').fill('3.6');
  await page.getByLabel('入点 (秒)').press('Tab');
  const clipped=(await latest()).clips[0];
  close(clipped.fadeIn,.075);close(clipped.fadeOut,.025);

  await load({fadeIn:1.5,fadeOut:.5,volume:.4});
  await visual.press('Enter');
  await track.press('Shift+ArrowRight');
  await page.click('[data-action=split]');
  const [left,right]=(await latest()).clips;
  assert.equal(left.fadeIn,.5);
  assert.equal(right.fadeOut,.5);
  assert.ok(!('fadeOut' in left)&&!('fadeIn' in right));
  assert.equal(right.volume,.4);
  await page.evaluate(()=>fixture.editor.load({
    clips:[{...fixture.next,duration:2},{...fixture.next,id:'other',duration:2}],
    captions:[{id:'title',text:'Independent',start:0,end:3,position:'bottom',style:'plain'}],
  }));
  await visual.press('Enter');
  assert.equal(await page.locator('.tl-volume').count(),0);
  await set('fade-in',1);
  await set('fade-out',1);
  assert.equal(await page.locator('.tl-frame img').evaluate(el=>getComputedStyle(el).opacity),'0');
  assert.equal(await page.locator('.tl-caption-overlay').evaluate(el=>getComputedStyle(el).opacity),'1');
  assert.ok(await page.locator('.tl-caption-overlay').isVisible());
  await page.getByLabel('时长 (秒)').fill('1');
  await page.getByLabel('时长 (秒)').press('Tab');
  const still=(await latest()).clips[0];
  close(still.fadeIn,.5);close(still.fadeOut,.5);
  await page.locator('.tl-visual .tl-clip').last().press('Enter');
  assert.equal(await page.locator('.tl-frame img').evaluate(el=>getComputedStyle(el).opacity),'1',
    'adjacent clips with the same URL need independent opacity');
}

async function checkTransitions(page){
  const clips=page.locator('.tl-visual .tl-clip'), bands=page.locator('.tl-transition-band');
  const effect=page.locator('.tl-transition'), length=page.locator('.tl-transition-duration');
  const track=page.locator('.tl-scroll'), incoming=page.locator('.tl-frame .tl-incoming');
  const counter=()=>page.textContent('.tl-counter');
  const count=()=>page.evaluate(()=>fixture.changes.length);
  const latest=()=>page.evaluate(()=>fixture.changes.at(-1));
  const action=key=>page.click('[data-action="'+key+'"]');
  const set=async(field,value)=>{await field.fill(String(value));await field.press('Tab');};
  const slots=doc=>doc.clips.map(c=>c.transition);
  await page.evaluate(()=>{
    const clips=['A','B','C'].map((id,i)=>{
      const canvas=document.createElement('canvas'), ctx=canvas.getContext('2d');
      canvas.width=canvas.height=8;
      ctx.fillStyle=['red','blue','green'][i];
      ctx.fillRect(0,0,8,8);
      return {id,name:id,kind:'image',url:canvas.toDataURL(),start:0,duration:3};
    });
    fixture.editor.load({fps:20,clips});
  });
  await clips.first().press('Enter');
  assert.equal(await effect.count(),0);
  assert.equal(await counter(),'1 / 180 帧');
  await clips.nth(1).press('Enter');
  assert.equal(await effect.inputValue(),'cut');
  await effect.selectOption('dissolve');
  assert.equal(await counter(),'56 / 170 帧');
  assert.equal(await incoming.evaluate(el=>Number(getComputedStyle(el).opacity)),.5);
  await set(length,1);
  assert.equal(await counter(),'51 / 160 帧');
  await clips.last().press('Enter');
  await effect.selectOption('dissolve');
  assert.equal(await counter(),'96 / 150 帧');
  assert.equal(await incoming.evaluate(el=>Number(getComputedStyle(el).opacity)),.5);
  assert.equal(await bands.count(),2);
  await checkLayout(page);
  const before=await count();
  for(const bad of [.05,2]){
    await set(length,bad);
    assert.equal(await length.inputValue(),'0.5');
    assert.equal(await count(),before,'reserve 0.05s of solo time between overlaps');
  }
  await effect.selectOption('wipeleft');
  const initial=await latest();
  const reset=()=>page.evaluate(doc=>fixture.editor.load(doc),initial);
  const dissolve={type:'dissolve',duration:1},wipe={type:'wipeleft',duration:.5};
  assert.deepEqual(slots(initial),[undefined,dissolve,wipe]);
  await clips.first().press('Enter');
  for(const [direction,ids] of [['right','BAC'],['right','BCA'],['left','BAC'],['left','ABC']]){
    await action(direction);
    const doc=await latest();
    assert.equal(doc.clips.map(c=>c.id).join(''),ids);
    assert.deepEqual(slots(doc),slots(initial),'the effects belong to the edit points');
    assert.deepEqual(await bands.evaluateAll(els=>els.map(el=>el.dataset.type)),['dissolve','wipeleft']);
  }

  // B runs from 2 to 5 seconds. Its first second and last half-second overlap.
  await bands.first().click();
  assert.equal(await counter(),'51 / 150 帧');
  const rejectSplit=async()=>{
    const edits=await count();
    await action('split');
    assert.equal(await count(),edits);
    assert.match(await page.evaluate(()=>fixture.messages.at(-1)),/转场/);
  };
  await rejectSplit();
  for(let i=0;i<4;i++)await track.press('Shift+ArrowRight');
  assert.equal(await counter(),'91 / 150 帧');
  await rejectSplit();
  await page.click('.tl-transition-preview');
  assert.equal(await counter(),'51 / 150 帧');
  await track.press('Shift+ArrowRight');
  await track.press('Shift+ArrowRight');
  await action('split');
  const split=await latest();
  assert.deepEqual(split.clips.map(c=>c.duration),[3,1.5,1.5,3]);
  assert.deepEqual(slots(split),[undefined,dissolve,undefined,wipe]);
  assert.equal(await counter(),'71 / 150 帧');

  for(const side of ['left','right']){
    await reset();
    const grip=clips.nth(1).locator('[data-trim="'+side+'"]');
    const r=await grip.boundingBox();
    // The incoming handle occupies the lower half, the outgoing one the upper.
    const x=r.x+r.width/2, y=r.y+r.height*(side==='left'?.75:.25);
    const scale=await page.locator('.tl-ruler span').nth(1).evaluate(el=>parseFloat(el.style.left)/parseFloat(el.textContent));
    const edits=await count();
    await page.mouse.move(x,y);
    await page.mouse.down();
    await page.mouse.move(x+(side==='left'?2:-2)*scale,y,{steps:5});
    await page.mouse.up();
    assert.equal(await count(),edits+1);
    const trimmed=await latest();
    assert.equal(trimmed.clips[1].duration,1.55,side+' handle must reserve both overlaps plus one frame');
    assert.deepEqual(slots(trimmed),slots(initial));
    assert.match(await counter(),/\/ 121 帧$/);
  }
  await reset();
  await clips.first().press('Enter');
  await action('delete');
  const remaining=await latest();
  assert.deepEqual(remaining.clips.map(c=>c.id),['B','C']);
  assert.deepEqual(slots(remaining),[undefined,wipe]);
  assert.equal(await bands.count(),1);
  assert.equal(await counter(),'1 / 110 帧');
}

async function checkCamera(page){
  const track=page.locator('.tl-scroll'), clips=page.locator('.tl-visual .tl-clip');
  const primary=page.locator('.tl-frame .tl-picture:not(.tl-incoming) img');
  const incoming=page.locator('.tl-frame .tl-incoming img');
  const latest=()=>page.evaluate(()=>fixture.changes.at(-1).clips);
  const load=items=>page.evaluate(items=>{
    const clips=items.map((item,i)=>({id:'shot'+i,name:'shot '+i,kind:'image',url:fixture.next.url,
      duration:2,start:0,fit:'cover',...item}));
    fixture.editor.load({fps:20,clips});
  },items);
  const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-5,'expected '+a+' near '+b);
  const motion=[
    {t:0,x:.3,y:.2,zoom:1.5},{t:.25,x:.2,y:.6,zoom:2},
    {t:.75,x:.8,y:.4,zoom:3},{t:1,x:.9,y:.8,zoom:1.2},
  ];
  // Walk the real transport controls and read each rendered pose, without
  // calling the camera interpolation or split helpers to build expectations.
  const walk=()=>page.evaluate(()=>{
    document.querySelector('[data-action=first]').click();
    const next=document.querySelector('[data-action=nextFrame]'), poses=[];
    do{
      const img=document.querySelector('.tl-picture:not(.tl-incoming) img');
      const [x,y]=img.style.objectPosition.split(' ').map(parseFloat);
      poses.push([x/100,y/100,Number(img.style.transform.slice(6,-1))]);
      if(next.disabled)break;
      next.click();
    }while(poses.length<100);
    return poses;
  });
  await load([{camera:motion}]);
  const original=await walk();
  assert.equal(original.length,40);
  assert.deepEqual(original[0],[.3,.2,1.5]);
  assert.deepEqual(original.at(-1),[.9,.8,1.2]);
  await clips.first().press('Enter');
  await track.press('Shift+ArrowRight');
  await track.press('Shift+ArrowRight');
  await page.click('[data-action=split]');
  const [left,right]=await latest();
  assert.deepEqual([left.duration,right.duration],[1,1]);
  assert.deepEqual([left.camera.length,right.camera.length],[3,3]);
  close(left.camera[1].t,.25*39/19);
  close(right.camera[1].t,(.75*39-20)/19);
  close(left.camera.at(-1).zoom,2+(19/39-.25)*2);
  close(right.camera[0].zoom,2+(20/39-.25)*2);
  const split=await walk();
  assert.equal(split.length,40);
  split.forEach((pose,i)=>pose.forEach((v,j)=>close(v,original[i][j])));

  for(const side of ['left','right']){
    await load([{camera:motion}]);
    const grip=clips.first().locator('[data-trim="'+side+'"]');
    const r=await grip.boundingBox(), x=r.x+r.width/2, y=r.y+r.height/2;
    const scale=await page.locator('.tl-ruler span').nth(1).evaluate(el=>parseFloat(el.style.left)/parseFloat(el.textContent));
    await page.mouse.move(x,y);
    await page.mouse.down();
    await page.mouse.move(x+scale*(side==='left'?.5:-.5),y,{steps:6});
    await page.mouse.up();
    const [shorter]=await latest();
    assert.ok(Math.abs(shorter.duration-1.5)<.025);
    assert.deepEqual(shorter.camera,motion);
    const trimmed=await walk();
    assert.equal(trimmed.length,30);
    assert.deepEqual(trimmed[0],original[0]);
    assert.deepEqual(trimmed.at(-1),original.at(-1));
  }
  const duration=page.getByLabel('时长 (秒)',{exact:true});
  await duration.fill('2.05');
  await duration.press('Tab');
  assert.deepEqual((await latest())[0].camera,motion);
  const retimed=await walk();
  assert.equal(retimed.length,41);
  assert.deepEqual(retimed[10],[.2,.6,2]);
  assert.deepEqual(retimed[30],[.8,.4,3]);
  assert.equal(await clips.first().locator('.tl-key').count(),4);
  const styles=img=>[img.style.transform,img.style.transformOrigin,img.style.objectPosition];
  await page.locator('.tl-fit').selectOption('contain');
  const [plain]=await latest();
  assert.equal(plain.fit,'contain');
  assert.ok(!('camera' in plain));
  assert.equal(await clips.first().locator('.tl-key').count(),0);
  assert.deepEqual(await primary.evaluate(styles),['','','']);

  // Both layers share a source URL but have distinct clocks in the overlap.
  // At its midpoint, the outgoing frame is 30/39 and the incoming one 10/39.
  await load([
    {camera:[{t:0,x:0,y:1,zoom:1},{t:1,x:1,y:0,zoom:2}]},
    {camera:[{t:0,x:1,y:0,zoom:3},{t:1,x:0,y:1,zoom:2}],transition:{type:'dissolve',duration:1}},
    {},
  ]);
  await page.click('.tl-transition-band');
  async function checkPose(image,x,y,z){
    const [transform,origin,position]=await image.evaluate(styles);
    assert.equal(origin,position);
    const coords=position.split(' ').map(parseFloat);
    close(coords[0]/100,x);close(coords[1]/100,y);
    close(Number(transform.slice(6,-1)),z);
  }
  await checkPose(primary,30/39,9/39,1+30/39);
  await checkPose(incoming,29/39,10/39,3-10/39);
  const promoted=await incoming.elementHandle();
  await track.press('Shift+ArrowRight');
  assert.ok(await promoted.evaluate(img=>img.isConnected&&!img.closest('.tl-incoming')));
  await checkPose(primary,19/39,20/39,3-20/39);
  await clips.last().press('Enter');
  assert.ok(await promoted.evaluate(img=>img.isConnected));
  assert.deepEqual(await promoted.evaluate(styles),['','',''],'a plain shot must reset the reused layer');
  await promoted.dispose();

  // Replacing a project while a draft is open must also release its preview
  // and both timeline layers. A late click on the old Apply cannot commit.
  await page.click('.tl-transition-band');
  await checkLayout(page);
  await page.click('.tl-camera');
  await page.waitForSelector('#cameraEditor[open] .cam-apply:enabled');
  await page.click('#cameraEditor .cam-push');
  assert.ok(await page.evaluate(()=>fixture.editor.hasDraft()));
  const cleared=await page.evaluate(()=>{
    const f=fixture, edits=f.changes.length;
    const dialog=document.querySelector('#cameraEditor'), apply=dialog.querySelector('.cam-apply');
    const media=[dialog.querySelector('.cam-media'),...document.querySelectorAll('.tl-frame img[src]')];
    f.key={};
    f.editor.load(null);
    apply.click();
    return {count:media.length,released:media.every(el=>!el.hasAttribute('src')),
      open:dialog.isConnected,dirty:f.editor.hasDraft(),writes:f.changes.length-edits};
  });
  assert.deepEqual(cleared,{count:3,released:true,open:false,dirty:false,writes:0});
  assert.equal(await incoming.count(),0);
  await page.evaluate(()=>fixture.editor.add(fixture.next));
  assert.deepEqual(await primary.evaluate(styles),['','','']);
}

async function checkSpeed(page) {
  const visual=page.locator('.tl-visual .tl-clip'),video=visual.first();
  const audio=page.locator('.tl-audio .tl-clip').first();
  const player=page.locator('.tl-frame video');
  const speed=page.getByLabel('播放速度');
  const count=()=>page.evaluate(()=>fixture.changes.length);
  const latest=()=>page.evaluate(()=>fixture.changes.at(-1));
  const close=(a,b,tolerance=.00001)=>assert.ok(Math.abs(a-b)<tolerance,`expected ${a} near ${b}`);
  const reset=(v={},a={})=>page.evaluate(([video,audio])=>{
    const f=fixture;
    f.sources.video=f.speedVideo;
    f.sources.audio=f.speedAudio;
    f.editor.load({
      clips:[{...f.speedVideo,...video},{...f.next,id:'still',duration:2}],
      audio:[{...f.speedAudio,...audio}],
    });
  },[v,a]);
  const trim=(clip,side,seconds)=>trimEdge(page,clip,side,seconds);
  await page.evaluate(()=>{
    const f=fixture;
    f.speedVideo={...f.long,kind:'video',id:'v',assetId:'v',originNodeId:'video',
      start:.5,duration:3,sourceDuration:4,muted:true};
    f.speedAudio={...f.long,id:'a',assetId:'a',originNodeId:'audio',
      start:.25,duration:2,sourceDuration:4,at:.25,volume:.35};
    f.options.onFrame=()=>{};
    f.nativeCapture=YukiiFrames.capture;
    YukiiFrames.capture=async(url,time,{start,end})=>{f.capture={time,start,end};return {blob:new Blob(),time}};
  });
  const before=await count();
  await reset();
  await visual.last().click();
  assert.equal(await speed.count(),0);
  await video.click();
  assert.equal(await speed.inputValue(),'1');
  assert.equal(await count(),before,'loading a legacy sequence should not save defaults');
  const previous=await player.evaluate(el=>el.currentTime);
  await speed.selectOption('2');
  const faster=await latest();
  assert.equal(faster.clips[0].duration,1.5);
  assert.equal(faster.clips[0].speed,2);
  assert.ok(!('speed' in faster.clips[1])&&!('speed' in faster.audio[0]));
  assert.equal(await player.evaluate(el=>el.playbackRate),2);
  close(await player.evaluate(el=>el.currentTime),previous,.001);
  await page.click('[data-action=capture]');
  const frame=await page.evaluate(()=>fixture.capture);
  close(frame.time,previous,.001);
  assert.equal(frame.start,.5);
  assert.equal(frame.end,3.5);
  await page.click('[data-action=continue]');
  assert.equal(await page.evaluate(()=>fixture.capture.end),3.5);
  await page.evaluate(()=>{
    fixture.sources.video={...fixture.speedVideo,id:'short',duration:3};
    fixture.editor.refreshSources();
  });
  await page.click('.tl-swap');
  await page.waitForFunction(()=>fixture.messages.at(-1)?.includes('新版只有'));
  assert.deepEqual(await latest(),faster,'the new source must cover the speed-adjusted out-point');
  await page.click('[data-action=split]');
  const [left,right]= (await latest()).clips;
  close(left.duration+right.duration,1.5);
  close(right.start,left.start+left.duration*2);
  close(right.start+right.duration*2,3.5);
  assert.equal(right.speed,2);
  await page.evaluate(doc=>fixture.editor.load(doc),faster);
  assert.equal(await player.evaluate(el=>el.playbackRate),2);
  const head=(await trim(video,'left',.25)).clips[0];
  close(head.start,1,.05);
  close(head.start+head.duration*2,3.5);
  const tail=(await trim(video,'right',2)).clips[0];
  close(tail.start+tail.duration*2,4);
  await page.getByLabel('入点 (秒)').fill('99');
  await page.getByLabel('入点 (秒)').press('Tab');
  const limited=(await latest()).clips[0];
  close(limited.start,3.9);
  close(limited.duration,.05);

  await reset();
  await audio.click();
  await speed.selectOption('0.5');
  const slow=(await latest()).audio[0];
  assert.equal(slow.duration,4);
  assert.equal(slow.at,.25);
  assert.equal(slow.volume,.35);
  const voice=await page.evaluate(()=>{
    const Original=window.Audio;
    window.Audio=class {
      constructor(){fixture.voice=this;this.paused=true;this.currentTime=0}
      pause(){this.paused=true}
      async play(){this.paused=false}
    };
    const play=document.querySelector('[data-action=play]');
    play.click();play.click();
    window.Audio=Original;
    return {...fixture.voice};
  });
  assert.equal(voice.playbackRate,.5);
  assert.equal(voice.volume,.35);
  close(voice.currentTime,1.25,.04);
  const trimmed=(await trim(audio,'left',.4)).audio[0];
  close(trimmed.at,.65,.03);
  close(trimmed.start,.45,.02);
  close(trimmed.start+trimmed.duration*.5,2.25);
  close(trimmed.at+trimmed.duration,4.25);
  await audio.click();
  await page.click('[data-action=split]');
  const [a,b]=(await latest()).audio;
  close(b.start,a.start+a.duration*.5);
  close(b.at,a.at+a.duration);
  close(b.start+b.duration*.5,2.25);
  assert.equal(b.speed,.5);

  await reset({duration:2});
  await video.click();
  for(const rate of ['3','0.75','1.25','1']){
    await speed.selectOption(rate);
    const clip=(await latest()).clips[0];
    close(clip.duration*clip.speed,2,.000001);
  }
  await speed.selectOption('0.5');
  await page.evaluate(()=>{
    fixture.sources.video={...fixture.speedVideo,id:'exact',duration:2.5};
    fixture.editor.refreshSources();
  });
  await page.click('.tl-swap');
  await page.locator('.tl-swap').waitFor({state:'detached'});
  const replaced=(await latest()).clips[0];
  assert.equal(replaced.assetId,'exact');
  assert.equal(replaced.speed,.5);
  assert.equal(replaced.duration,4);
  assert.equal(replaced.sourceDuration,2.5);

  // Summing rounded thirds must not seek the preceding clip at the cut.
  await page.evaluate(()=>{
    const clip=fixture.speedVideo;
    fixture.editor.load({clips:[
      {...clip,id:'first',speed:3,duration:2/3},
      {...clip,id:'second',speed:3,duration:2/3},
      {...clip,id:'third',speed:1.3,start:1.5,duration:1,muted:false},
    ]});
  });
  await visual.last().press('Enter');
  assert.equal(await speed.inputValue(),'1.3');
  close(await player.evaluate(el=>el.playbackRate),1.3);
  assert.equal(await player.evaluate(el=>el.muted),false);
  await page.click('[data-action=capture]');
  close(await page.evaluate(()=>fixture.capture.time),1.5);
  await reset({duration:.2});
  await video.click();
  await speed.selectOption('4');
  assert.equal((await latest()).clips[0].duration,.05);
  const edited=await count();
  await reset({duration:.08});
  await video.click();
  await speed.selectOption('4');
  assert.equal(await speed.inputValue(),'1');
  assert.match(await page.evaluate(()=>fixture.messages.at(-1)),/不足/);
  await reset({duration:200,sourceDuration:201});
  await video.click();
  await speed.selectOption('0.25');
  assert.match(await page.evaluate(()=>fixture.messages.at(-1)),/超过/);
  await reset({}, {at:599,duration:1});
  await audio.click();
  await speed.selectOption('0.5');
  assert.equal(await count(),edited,'out-of-range changes must not modify the timeline');
  await page.evaluate(()=>{YukiiFrames.capture=fixture.nativeCapture});
}

// Hold video probes so tests can supply exact source times or change projects
// before the decoder finishes. Image loading still uses the real browser.
function installBatchProbes(){
  const f=fixture;
  f.options.canEdit=()=>!f.locked;
  f.probes=[];
  f.movie={kind:'video',id:'movie',name:'Movie',url:f.long.url,originNodeId:'story'};
  f.sources.story=f.movie;
  const create=document.createElement.bind(document);
  document.createElement=(tag,...args)=>{
    if(tag!=='video')return create(tag,...args);
    const probe=create('video');
    probe.requests=[];
    Object.defineProperties(probe,{
      src:{set(url){probe.requests.push(url)}},videoWidth:{value:32},videoHeight:{value:18},
    });
    probe.load=()=>{probe.released=true};
    probe.finish=duration=>{
      Object.defineProperty(probe,'duration',{value:duration});
      if(duration==null)probe.onerror?.();
      else if(probe.onloadedmetadata)probe.onloadedmetadata();
      else probe.onloadeddata?.();
    };
    f.probes.push(probe);
    return probe;
  };
}

async function checkSingleAdds(page){
  await page.evaluate(installBatchProbes);
  const ordered=await page.evaluate(async()=>{
    const f=fixture, start=f.changes.length;
    f.editor.load(null);
    f.editor.add(f.next);
    const immediate=f.changes.length-start;
    const still={...f.next,id:'still'};
    const requests=[
      f.editor.add(f.movie),f.editor.add(still),f.editor.add({...f.movie,id:'second'}),
      f.editor.add({...f.short,duration:1}),
    ];
    still.id='changed';
    f.probes[1].finish(2);
    const blocked=await f.editor.addMany([f.next]);
    const intermediate=f.changes.length-start;
    f.probes[0].finish(4);
    await Promise.all(requests);
    const edits=f.changes.slice(start);
    f.editor.load(edits.at(-2)); // One undo removes just the audio.
    const afterUndo=document.querySelectorAll('.tl-visual .tl-clip').length;
    return {immediate,intermediate,blocked,afterUndo,
      steps:edits.map(doc=>[...doc.clips,...doc.audio].map(c=>c.assetId)),
      lengths:edits.at(-1).clips.map(c=>c.duration),at:edits.at(-1).audio[0].at};
  });
  assert.deepEqual(ordered,{immediate:1,intermediate:1,blocked:false,afterUndo:4,
    steps:[['v2'],['v2','movie'],['v2','movie','still'],['v2','movie','still','second'],
      ['v2','movie','still','second','short']],lengths:[3,4,3,2],at:10});

  const recovery=await page.evaluate(async()=>{
    const f=fixture, start=f.changes.length, messages=f.messages.length;
    f.editor.load(null);
    const requests=[f.editor.add(f.movie),f.editor.add(f.next),f.editor.add(f.movie)];
    f.probes.at(-1).finish(2);
    f.probes.at(-2).finish(null);
    await Promise.all(requests);
    const next=await f.editor.addMany([f.next]);
    return {next,messages:f.messages.slice(messages),steps:f.changes.slice(start).map(d=>d.clips.map(c=>c.assetId))};
  });
  assert.equal(recovery.next,true);
  assert.deepEqual(recovery.steps,[['v2'],['v2','movie'],['v2','movie','v2']]);
  assert.equal(recovery.messages.length,1);
  assert.match(recovery.messages[0],/无法读取时长/);

  const cancelled=await page.evaluate(async()=>{
    const f=fixture, start=f.changes.length, messages=f.messages.length;
    const old=[f.editor.add(f.movie),f.editor.add(f.next)];
    const stale=f.probes.at(-1);
    f.key={};f.editor.load(null);
    const released=stale.released;
    f.editor.add(f.next);
    const immediate=f.changes.length-start;
    stale.finish(5);
    await Promise.all(old);
    const locked=[f.editor.add(f.movie),f.editor.add(f.next)];
    f.locked=true;
    f.probes.at(-1).finish(1);
    await Promise.all(locked);
    f.locked=false;
    const undone=[f.editor.add(f.movie),f.editor.add(f.next)];
    f.editor.load(null);
    await Promise.all(undone);
    delete document.createElement;
    return {released,immediate,changes:f.changes.length-start,messages:f.messages.length-messages};
  });
  assert.deepEqual(cancelled,{released:true,immediate:1,changes:1,messages:0});
}

async function checkSegments(page){
  await page.evaluate(installBatchProbes);
  const visual=page.locator('.tl-visual .tl-clip');
  const url=await page.evaluate(()=>fixture.movie.url);
  const round=s=>Math.round(s*1e6)/1e6;
  const submit=(segments,fps,seconds,opts={})=>page.evaluate(async([segments,fps,seconds,opts])=>{
    const f=fixture;
    const prefix=Array.from({length:opts.prefix??1},(_,i)=>({
      ...f.next,id:'existing-'+i,start:0,duration:opts.duration??1,
    }));
    f.editor.load({clips:prefix,fps:24});
    const offset=f.probes.length, edits=f.changes.length, notices=f.messages.length;
    const pending=f.editor.addSegments({...f.movie,...opts.asset},segments,fps);
    const reads=f.probes.slice(offset);
    for(const probe of reads)probe.finish(seconds);
    const ok=await pending;
    return {ok,commits:f.changes.length-edits,notes:f.messages.length-notices,
      requests:reads.map(p=>p.requests),released:reads.every(p=>p.released),
      clips:ok?f.changes.at(-1).clips.slice(prefix.length):null};
  },[segments,fps,seconds,opts]);
  // Deliberately use a different project FPS. Only source frame boundaries
  // determine the cuts, even for recurring fractional frame durations.
  for(const [n,fps,drift,frames=14] of [[2,14,0],[3,5,-.002],[4,11,.002],[4,4,0],
    [2,24,0,5],[3,24,0,22],[4,24,0,39],[4,24,0,56]]){
    const seconds=(1+(frames-1)*n)/fps+drift;
    const prefix=n===4?60:1;
    const asset=fps===24?{params:{h3:true,frames,segments:n,fps}}:{};
    const result=await submit(n,fps,seconds,{prefix,asset});
    assert.equal(result.ok,true,'valid '+n+'-segment video at '+fps+' fps with '+drift+' s drift');
    assert.equal(result.commits,1);
    assert.deepEqual(result.requests,[[url]],'one source decode, regardless of segment count');
    assert.ok(result.released);
    assert.equal(await visual.count(),prefix+n);
    assert.equal(result.clips.length,n);
    assert.equal(new Set(result.clips.map(c=>c.id)).size,n);
    let end=0;
    for(const [i,clip] of result.clips.entries()){
      assert.equal(clip.assetId,'movie');
      assert.equal(clip.kind,'video');
      assert.equal(clip.url,url);
      assert.equal(clip.originNodeId,'story');
      assert.ok(clip.name.startsWith('第 '+(i+1)+' 段'));
      assert.equal(clip.sourceDuration,round(seconds));
      assert.equal(clip.start,end,'no duplicate seam frame or gap');
      end=round(i===n-1?seconds:(frames+(frames-1)*i)/fps);
      assert.equal(clip.duration,round(end-clip.start));
      assert.equal(round(clip.start+clip.duration),end);
    }
  }
  for(const args of [
    [1,7,2],[5,7,66/7],[2.5,7,33.5/7],['2',7,27/7],[2,3,9],[2,15,27/15],
    [2,4.5,6],[2,'7',27/7],[2,7,27/7,{asset:{kind:'image'}}],[2,7,27/7,{asset:{url:''}}],
    [3,5,null],[3,5,8.0021],[3,5,7.9979],[4,7,53/7,{prefix:61}],[2,7,27/7,{duration:598}],
    [2,24,27/24,{asset:{params:{h3:true,frames:14}}}],
    [3,24,66/24,{asset:{params:{h3:true,frames:22}}}],
  ]){
    const result=await submit(...args);
    assert.equal(result.ok,false,'reject '+JSON.stringify(args));
    assert.equal(result.commits,0,'rejected sequences never create undo entries');
    assert.ok(result.released&&result.notes>0);
    assert.equal(await visual.count(),args[3]?.prefix??1,'no partial insertion on failure');
  }
  const interrupted=await page.evaluate(async()=>{
    const f=fixture, offset=f.probes.length, edits=f.changes.length;
    const pending=f.editor.addSegments(f.movie,2,7);
    const duplicate=await f.editor.addMany([f.next]);
    f.key={};f.editor.load(null);
    f.probes.at(-1).finish(27/7);
    delete document.createElement;
    return [await pending,duplicate,f.probes.length-offset,f.probes.at(-1).released,f.changes.length-edits];
  });
  assert.deepEqual(interrupted,[false,false,1,true,0]);
  assert.equal(await visual.count(),0);
}

async function checkRanges(page){
  await page.evaluate(installBatchProbes);
  const result=await page.evaluate(async()=>{
    const f=fixture;
    f.pick={...f.movie,url:'/outputs/'+'a'.repeat(32)+'.mp4',duration:.2,muted:true};
    // A bundle may deduplicate two distinct versions into the same file.
    f.sources.story={...f.pick,id:'current'};
    f.options.takes=id=>id==='story'?[f.pick,f.sources.story]:[];
    f.original={fps:24,width:720,height:1280,clips:[
      {...f.next,id:'a',start:0,duration:2},
      {...f.next,id:'b',start:0,duration:1,transition:{type:'dissolve',duration:.25}}
    ],audio:[{...f.long,id:'bed',start:.25,duration:1,at:.5,volume:.5}],workArea:{first:2,end:30}};
    f.editor.load(f.original);
    const before=f.changes.length,asset={...f.pick};
    const cuts=[{start:2.95,duration:.05},{start:.25,duration:.3-.25},
      {start:.25,duration:.05},{start:1/7,duration:3/7},{start:1,duration:2}];
    const pending=f.editor.addRanges(asset,cuts);
    cuts[1].start=99;
    asset.name='edited';
    const duplicate=await f.editor.addRanges(f.pick,cuts).then(()=>'',e=>e.message);
    f.sources.story={...f.pick,id:'newer'};
    const probes=f.probes.slice();
    probes[0].finish(2.9995);
    const ok=await pending;
    return {ok,duplicate,commits:f.changes.length-before,original:f.original,url:f.pick.url,
      edit:f.changes.at(-1),requests:probes.map(p=>p.requests),released:probes[0].released};
  });
  const {edit,original}=result;
  assert.equal(result.ok,true);
  assert.deepEqual(result.requests,[[result.url]]);
  assert.ok(result.released);
  assert.match(result.duplicate,/等待/);
  assert.equal(result.commits,1);
  assert.deepEqual({...edit,clips:edit.clips.slice(0,2)},original);
  const added=edit.clips.slice(2);
  assert.equal(new Set(added.map(c=>c.id)).size,5);
  assert.deepEqual(added.map(c=>[c.start,c.duration]),[
    [2.9495,.05],[.25,.05],[.25,.05],[.142857,.428571],[1,1.9995]
  ]);
  assert.ok(added.every(c=>c.kind==='video'&&c.url===result.url&&c.assetId==='movie'&&
    c.name==='Movie'&&c.originNodeId==='story'&&c.sourceDuration===2.9995&&!c.muted));
  assert.equal(await page.locator('.tl-visual .tl-new').count(),5);
  const visual=page.locator('.tl-visual .tl-clip');
  for(const snapshot of [original,edit]){
    await page.evaluate(value=>fixture.editor.load(value),snapshot);
    assert.equal(await visual.count(),snapshot.clips.length);
  }

  const boundaries=await page.evaluate(async()=>{
    const f=fixture, cuts=[{start:0,duration:1}];
    f.editor.load({clips:[{...f.next,start:0,duration:599}]});
    f.options.takes=()=>[];
    // A stale origin must not point at a different take with the same URL.
    const work=f.editor.addRanges(f.pick,cuts);
    f.probes.at(-1).finish(1);
    const ok=await work, clip=f.changes.at(-1).clips.at(-1), edits=f.changes.length;
    const failures=[];
    async function reject(asset,ranges,seconds=1,signal){
      const offset=f.probes.length;
      const pending=f.editor.addRanges(asset,ranges,signal);
      f.probes.slice(offset).forEach(p=>p.finish(seconds));
      try{failures.push(await pending);}catch(error){if(!error.message)failures.push('no message');}
    }
    await reject(f.pick,cuts);
    f.editor.load({clips:Array.from({length:63},(_,i)=>({...f.next,id:'c'+i,start:0,duration:1}))});
    await reject(f.pick,[...cuts,...cuts]);
    f.editor.load(null);
    for(const invalid of [null,[],{},Array(65).fill(cuts[0]),[null],[{}],Array(1),
      ...[NaN,-1,Infinity,null,'2',86400.001].map(start=>[{start,duration:.1}]),
      ...[NaN,-1,Infinity,null,'2',0,.049,600.001].map(duration=>[{start:0,duration}])])
      await reject(f.pick,invalid);
    for(const asset of [null,f.next,{...f.pick,id:4},{...f.pick,name:{}},{...f.pick,originNodeId:[]},
      {...f.pick,url:''},{...f.pick,url:'https://example.invalid/file.mp4'}])await reject(asset,cuts);
    await reject(f.pick,cuts,1,{});
    await reject(f.pick,cuts,null);
    await reject(f.pick,[{start:.2,duration:.1},...cuts],.999499);
    await reject(f.pick,[{start:0,duration:.05}],.0499);
    return {ok,clip,failures,edits:f.changes.length-edits};
  });
  assert.ok(boundaries.ok);
  assert.equal(boundaries.clip.originNodeId,undefined);
  assert.equal(boundaries.clip.assetId,'movie');
  assert.deepEqual(boundaries.failures,[]);
  assert.equal(boundaries.edits,0);

  const stopped=await page.evaluate(async()=>{
    const f=fixture,cuts=[{start:0,duration:.5}],edits=f.changes.length;
    const controller=new AbortController();
    const add=signal=>f.editor.addRanges(f.pick,cuts,signal);
    const cancelled=add(controller.signal);
    controller.abort();
    const pre=await add(controller.signal);
    f.options.takes=()=>[f.pick];
    const stale=add().catch(error=>error.message);
    f.options.takes=()=>[];
    f.probes.at(-1).finish(1);
    const lost=await stale;
    const pending=add().catch(error=>error.message);
    document.querySelector('[data-action=addCaption]').click();
    const field=document.querySelector('.tl-caption-text');
    field.value='未保存的字幕';
    field.dispatchEvent(new Event('input',{bubbles:true}));
    f.probes.at(-1).finish(1);
    const draft=await pending;
    const untouched=f.editor.hasDraft()&&field.value==='未保存的字幕';
    document.querySelector('[data-action=cancelCaption]').click();
    const switching=add();
    f.key={};f.editor.load(null);
    const switched=await switching;
    const allReleased=f.probes.every(p=>p.released);
    delete document.createElement;
    delete f.options.takes;
    return {cancelled:await cancelled,pre,lost,draft,untouched,switched,allReleased,edits:f.changes.length-edits};
  });
  assert.equal(stopped.cancelled,false);
  assert.equal(stopped.pre,false);
  assert.match(stopped.lost,/来源/);
  assert.match(stopped.draft,/字幕/);
  assert.ok(stopped.untouched&&stopped.allReleased);
  assert.equal(stopped.switched,false);
  assert.equal(stopped.edits,0);
}

async function checkJoin(page){
  await page.evaluate(installBatchProbes);
  const pair=await page.evaluate(async()=>{
    const f=fixture, editor=f.editor, before=f.changes.length;
    editor.load(null);
    const empty=editor.joinTail();
    const source={...f.movie,url:'/api/assets/'+'a'.repeat(64),duration:.1};
    const take={...source,id:'take',url:'/outputs/'+'b'.repeat(32)+'.mp4',originNodeId:'shot',name:'续拍'};
    f.sources.story={...source,id:'newer'};
    f.sources.shot={...take,id:'newest'};
    f.options.takes=id=>id==='story'?[source]:id==='shot'?[take]:[];
    f.join={source,take,start:.375,end:2,skip:1/7,transition:{type:'dissolve',duration:.25}};
    const request=structuredClone(f.join), work=editor.joinShots(request);
    request.source.name='edited';request.transition.duration=.1;
    const duplicate=await editor.joinShots(f.join).then(()=>'',e=>e.message);
    const probes=f.probes.slice();
    probes[1].finish(2);
    probes[0].finish(3.375);
    const ok=await work;
    const last=editor.joinTail();
    last.transition.duration=1;
    return {empty,ok,duplicate,commits:f.changes.length-before,edit:f.changes.at(-1),last:editor.joinTail(),
      urls:[source.url,take.url],requests:probes.map(p=>p.requests),released:probes.every(p=>p.released)};
  });
  assert.equal(pair.empty,null);
  assert.ok(pair.ok&&pair.released);
  assert.match(pair.duplicate,/等待/);
  assert.equal(pair.commits,1);
  assert.deepEqual(pair.requests,pair.urls.map(url=>[url]));
  const [first,last]=pair.edit.clips;
  assert.notEqual(first.id,last.id);
  assert.deepEqual(pair.last,last);
  assert.deepEqual(pair.edit.clips.map(c=>[c.assetId,c.originNodeId,c.name,c.start,c.duration,c.sourceDuration,c.transition]),[
    ['movie','story','Movie',.375,1.625,3.375,undefined],
    ['take','shot','续拍',.142857,1.857143,2,{type:'dissolve',duration:.25}]
  ]);
  assert.deepEqual(pair.edit.clips.map(c=>c.url),pair.urls);
  assert.ok(!first.muted&&!last.muted);
  const reuse=await page.evaluate(async first=>{
    const f=fixture,{source,start,end}=f.join;
    const tail={...first,volume:.4,fadeIn:.1,fit:'cover',camera:[{t:0,x:.3,y:.4,zoom:1.2}],
      transition:{type:'wipeleft',duration:.25}};
    const matches=c=>YukiiJoinMatches(c,source,start,end);
    const checks=[matches(tail),matches({...tail,assetId:undefined,speed:1,duration:1.6250004}),
      ...[{kind:'image'},{assetId:'other'},{url:'x'},{speed:.75},{start:.375001},{duration:1.625001}].map(diff=>matches({...tail,...diff}))];
    f.prior={fps:24,width:720,height:1280,clips:[{...f.next,id:'prefix',start:0,duration:2.03},tail],
      audio:[{...f.long,id:'bed',start:0,duration:1,at:.5}],workArea:{first:2,end:30}};
    f.editor.load(f.prior);
    f.editor.joinTail().camera[0].x=1;
    const before=f.changes.length, base=f.probes.length;
    f.reuse={source,take:f.join.take,start,end,tailId:tail.id};
    const pending=f.editor.joinShots(f.reuse);
    const probes=f.probes.slice(base);
    probes[0].finish(3.375);probes[1].finish(2);
    return {checks,ok:await pending,commits:f.changes.length-before,prior:f.prior,edit:f.changes.at(-1),
      requests:probes.map(p=>p.requests)};
  },first);
  assert.deepEqual(reuse.checks,[true,true,false,false,false,false,false,false]);
  assert.ok(reuse.ok);
  assert.equal(reuse.commits,1);
  // The cut falls at 81.72 frames, so the first take frame is 82 (display 83).
  assert.match(await page.locator('.tl-counter').textContent(),/^83 /);
  assert.deepEqual(reuse.requests,pair.requests);
  assert.deepEqual({...reuse.edit,clips:reuse.edit.clips.slice(0,-1)},reuse.prior);
  const added=reuse.edit.clips.at(-1);
  assert.deepEqual([added.start,added.duration,added.assetId,added.transition],[0,2,'take',undefined]);
  for(const snapshot of [reuse.prior,reuse.edit]){
    assert.deepEqual(await page.evaluate(doc=>{
      fixture.editor.load(doc);
      return fixture.editor.joinTail();
    },snapshot),snapshot.clips.at(-1));
  }
  // A legacy end mark rounded up to 3.000 must produce the same 50 ms
  // cut through both entry points, without referencing time past the file.
  const legacy=await page.evaluate(async()=>{
    const f=fixture,{source,take}=f.join;
    f.editor.load(null);
    const direct=f.editor.addRanges(source,[{start:2.95,duration:.05}]);
    f.probes.at(-1).finish(2.9995);
    await direct;
    const picked=f.editor.joinTail();
    f.editor.load(null);
    const joined=f.editor.joinShots({source,take,start:2.95,end:3});
    f.probes.at(-2).finish(2.9995);f.probes.at(-1).finish(2);
    await joined;
    return [picked,f.changes.at(-1).clips[0]];
  });
  assert.deepEqual([legacy[1].start,legacy[1].duration,legacy[1].sourceDuration],[2.9495,.05,2.9995]);
  assert.deepEqual({...legacy[1],id:legacy[0].id},legacy[0]);
  const bounds=await page.evaluate(async()=>{
    const f=fixture, edits=f.changes.length, failures=[];
    async function attempt(settings,a=3.375,b=2){
      const base=f.probes.length, work=f.editor.joinShots(settings);
      f.probes.slice(base).forEach((p,i)=>p.finish(i?b:a));
      return work;
    }
    async function reject(...args){
      try{failures.push(await attempt(...args));}catch(e){if(!e.message)failures.push('no message');}
    }
    await reject(f.reuse); // The just-appended take is now the tail.
    f.editor.load(f.prior);
    for(const diff of [{tailId:'wrong'},{start:.375001},{end:2.001},{skip:NaN},{skip:-1},
      {take:f.next},{source:{...f.reuse.source,id:'wrong'}},{transition:{type:'wipeleft',duration:.2}},
      {transition:{type:'dissolve',duration:1.4}}])await reject({...f.reuse,...diff});
    await reject(f.reuse,null);
    await reject(f.reuse,1.999999);
    await reject(f.join,1.999499);
    await reject(f.reuse,3,null);
    await reject({...f.reuse,skip:1.951});
    const prefix=n=>Array.from({length:n},(_,i)=>({...f.next,id:'prefix'+i,start:0,duration:1}));
    const tail=f.prior.clips.at(-1);
    f.editor.load({clips:[...prefix(62),tail]});
    await reject(f.join);
    f.editor.load({clips:[{...prefix(1)[0],duration:596.875},tail]});
    await reject(f.reuse);
    const unexpected=f.changes.length-edits;
    const exact=await attempt({...f.reuse,transition:{type:'dissolve',duration:.25}});
    f.editor.load({clips:[...prefix(62),tail]});
    const max=await attempt(f.reuse);
    return {failures,unexpected,exact,max,count:f.changes.at(-1).clips.length};
  });
  assert.deepEqual(bounds,{failures:[],unexpected:0,exact:true,max:true,count:64});
  const interrupted=await page.evaluate(async()=>{
    const f=fixture, edits=f.changes.length;
    f.editor.load(f.prior);
    const pending=f.editor.joinShots(f.reuse);
    f.editor.add(f.next);
    return [await pending,f.changes.length-edits,f.editor.joinTail().kind];
  });
  assert.deepEqual(interrupted,[false,1,'image']);
  const stopped=await page.evaluate(async()=>{
    const f=fixture, edits=f.changes.length;
    f.editor.load(f.prior);
    const add=signal=>f.editor.joinShots(f.reuse,signal);
    const controller=new AbortController(), work=add(controller.signal);
    f.probes.at(-2).finish(3.375);
    controller.abort();
    const cancelled=await work, pre=await add(controller.signal);
    const lost=add().catch(e=>e.message);
    f.options.takes=()=>[];
    f.probes.at(-2).finish(3.375);f.probes.at(-1).finish(2);
    const stale=await lost;
    const switching=add();
    f.key={};f.editor.load(null);
    const switched=await switching;
    // A dissolve also creates a playsInline preview layer, not a probe.
    const released=f.probes.filter(p=>!p.playsInline).every(p=>p.released);
    delete document.createElement;
    delete f.options.takes;
    return {cancelled,pre,stale,switched,released,edits:f.changes.length-edits};
  });
  assert.match(stopped.stale,/来源/);
  assert.deepEqual([stopped.cancelled,stopped.pre,stopped.switched,stopped.released,stopped.edits],[false,false,false,true,0]);
}

async function checkAssembly(page){
  await page.evaluate(installBatchProbes);
  const visual=page.locator('.tl-visual .tl-clip'), audio=page.locator('.tl-audio .tl-clip');
  const latest=()=>page.evaluate(()=>fixture.changes.at(-1));
  const count=()=>page.evaluate(()=>fixture.changes.length);
  const before=await count();
  const mixed=await page.evaluate(async()=>{
    const f=fixture;
    f.still={...f.next,id:'still',originNodeId:'still'};
    f.movie2={...f.movie,id:'movie2',originNodeId:'story2'};
    f.voice1={...f.long,originNodeId:'voice1'};
    f.voice2={...f.short,originNodeId:'voice2'};
    Object.assign(f.sources,{still:f.still,story2:f.movie2,voice1:f.voice1,voice2:f.voice2});
    f.editor.toggle(false);
    f.editor.load({fps:20,clips:[{...f.still,id:'original',duration:2}],
      audio:[{...f.voice1,id:'bed',start:.1,duration:2,at:1.5,volume:.45}]});
    // Cached lengths should never truncate a rough cut. Read real WAV metadata
    // and finish the two video probes in reverse to exercise stable ordering.
    const first={...f.movie,duration:.1};
    const pending=f.editor.assemble([{...f.voice1,duration:.1},first,f.still,f.movie2,f.voice2],
      {imageDuration:.75,fit:'cover'});
    first.name='edited after submission';
    f.probes[1].finish(1.75);
    f.probes[0].finish(2.125);
    return pending;
  });
  assert.equal(mixed,true);
  assert.equal(await count(),before+1,'all media must enter history together');
  assert.equal(await visual.count(),4);
  assert.equal(await audio.count(),3);
  assert.ok(await visual.first().isVisible());
  const {clips,audio:sounds}=await latest();
  assert.equal(clips[0].id,'original');
  assert.equal(clips[1].name,'Movie');
  assert.deepEqual(clips.slice(1).map(c=>[c.originNodeId,c.duration,c.fit]),[
    ['story',2.125,'cover'],['still',.75,'cover'],['story2',1.75,'cover'],
  ]);
  assert.deepEqual(sounds.map(c=>[c.id==='bed',c.at,c.duration]),[
    [true,1.5,2],[false,2,4],[false,6,1],
  ]);
  assert.equal(sounds[0].volume,.45);
  assert.deepEqual(sounds.slice(1).map(c=>c.originNodeId),['voice1','voice2']);
  for(const c of [clips[1],clips[3],...sounds.slice(1)]){
    assert.equal(c.start,0);
    assert.equal(c.sourceDuration,c.duration);
    if(c.kind==='audio'){
      assert.ok(!('fit' in c));
      assert.equal(c.volume,1);
    }
  }
  assert.equal(new Set([...clips,...sounds].map(c=>c.id)).size,7);
  assert.match(await page.evaluate(()=>fixture.messages.at(-1)),/音频.*超出/);

  await page.click('[data-action=first]');
  await page.locator('.tl-scroll').press('Shift+ArrowRight');
  assert.ok(await page.evaluate(()=>fixture.editor.assemble([fixture.voice2,fixture.voice1])));
  assert.deepEqual((await latest()).audio.slice(-2).map(c=>c.at),[.5,1.5]);
  assert.deepEqual((await latest()).clips,clips);
  await page.evaluate(()=>fixture.editor.load({clips:[{...fixture.still,duration:1}]}));
  await page.locator('.tl-ruler').click({position:{x:170,y:6}});
  assert.equal(await page.locator('#timeline time').textContent(),'00:01:00 / 00:01:00');
  assert.ok(await page.evaluate(()=>fixture.editor.assemble([fixture.voice2])));
  assert.equal((await latest()).audio[0].at,0,'audio at the end restarts from zero');
  assert.ok(await page.evaluate(()=>fixture.editor.assemble([fixture.still])));
  const image=(await latest()).clips.at(-1);
  assert.equal(image.fit,'contain');
  assert.equal(image.duration,3);
  assert.equal(await count(),before+4);

  const failures=await page.evaluate(async()=>{
    const f=fixture, failures=[];
    const reject=async(items,settings)=>{
      try{failures.push(await f.editor.assemble(items,settings));}
      catch(e){if(!(e instanceof Error&&/[\u4e00-\u9fff]/.test(e.message)))failures.push(String(e));}
    };
    for(const imageDuration of [.049,600.01,NaN,Infinity,'3',null])await reject([f.still],{imageDuration});
    await reject([f.still],{fit:'crop'});
    await reject([f.still],{signal:{}});
    await reject([]);
    await reject([f.still,{kind:'text',url:'bad'}]);
    await reject([f.still,{...f.voice2,url:''}]);
    await reject([{...f.still,originNodeId:'missing'}]);
    await reject(Array(63).fill(f.still));
    await reject(Array(16).fill(f.voice2));
    await reject([f.still,{kind:'audio',url:'data:audio/wav;base64,AAAA'}]);
    await reject([f.voice2,{kind:'image',url:'data:image/png;base64,AAAA'}]);
    const bad=reject([f.movie,f.movie2]);
    f.probes.at(-1).finish(null);
    await bad;
    const stale=reject([f.movie]);
    f.sources.story=null;
    f.probes.at(-1).finish(2);
    await stale;
    f.sources.story=f.movie;
    f.editor.load({clips:[{...f.still,duration:599.8}]});
    await reject([f.still],{imageDuration:.21});
    await reject([f.voice2,f.still],{imageDuration:.05});
    return failures;
  });
  assert.deepEqual(failures,[],'invalid cuts reject with an actionable error');
  assert.equal(await count(),before+4);
  assert.equal(await visual.count(),1);
  assert.equal(await audio.count(),0);

  const cancelled=await page.evaluate(async()=>{
    const f=fixture, controller=new AbortController(), signal=controller.signal;
    f.editor.load(null);
    const start=f.probes.length;
    const work=f.editor.assemble(Array(12).fill(f.movie),{signal});
    const concurrent=f.probes.length-start;
    controller.abort();
    const stopped=await work, preAborted=await f.editor.assemble([f.movie],{signal});
    const reads=f.probes.length-start;
    const stale=f.editor.assemble([f.movie]);
    f.key={};f.editor.load(null);
    const switched=await stale;
    const released=f.probes.every(probe=>probe.released);
    delete document.createElement;
    return {concurrent,reads,stopped,preAborted,switched,released};
  });
  assert.deepEqual(cancelled,{concurrent:4,reads:4,stopped:false,preAborted:false,switched:false,released:true});
  assert.equal(await count(),before+4);
  assert.equal(await visual.count(),0);
  assert.ok(await page.evaluate(()=>fixture.editor.assemble([fixture.still],{imageDuration:600})));
  assert.equal((await latest()).clips[0].duration,600);
}

async function checkBatches(page) {
  const visual=page.locator('.tl-visual .tl-clip');
  const count=()=>page.evaluate(()=>fixture.changes.length);
  const before=await count();
  await page.evaluate(installBatchProbes);
  const duplicate=await page.evaluate(async()=>{
    const f=fixture;
    f.editor.toggle(false);
    f.editor.load(null);
    const first={...f.movie,duration:1.25};
    const second={...f.movie,id:'two',originNodeId:'second'};
    f.batch=f.editor.addMany([f.next,first,second,f.next]);
    first.name='changed during the request';
    return f.editor.addMany([f.next]);
  });
  assert.equal(duplicate,false);
  assert.equal(await count(),before);
  assert.equal(await visual.count(),0);
  assert.ok(await page.evaluate(async()=>{
    fixture.probes[1].finish(3);
    fixture.probes[0].finish(2);
    return fixture.batch;
  }));
  assert.equal(await count(),before+1,'the entire selection is one undo step');
  assert.equal(await visual.count(),4);
  assert.ok(await visual.first().isVisible());
  const initial=await page.evaluate(()=>fixture.changes.at(-1));
  assert.deepEqual(initial.clips.map(c=>c.assetId),['v2','movie','two','v2']);
  assert.deepEqual(initial.clips.map(c=>c.duration),[3,1.25,3,3]);
  assert.deepEqual(initial.clips.map(c=>c.originNodeId),['picture','story','second','picture']);
  assert.equal(initial.clips[1].sourceDuration,2);
  assert.equal(initial.clips[1].name,'Movie');
  assert.equal(new Set(initial.clips.map(c=>c.id)).size,4);

  const failures=await page.evaluate(async()=>{
    const f=fixture, failures=[];
    async function reject(items,duration){
      const messages=f.messages.length;
      const result=f.editor.addMany(items);
      if(duration!==undefined)f.probes.at(-1).finish(duration);
      failures.push([await result,f.messages.length-messages]);
    }
    await reject([]);
    await reject([f.next,f.short]);
    await reject([f.next,{...f.next,url:''}]);
    await reject([f.next,{...f.next,url:'data:image/png;base64,AAAA'}]);
    await reject(Array(61).fill(f.next));
    await reject([f.next,f.movie],null);
    await reject([f.next,f.movie],.01);
    await reject([f.next,{...f.movie,duration:2}],1);
    await reject([f.next,f.movie],590);
    return failures;
  });
  for(const [ok,notices] of failures){
    assert.equal(ok,false);
    assert.equal(notices,1,'each invalid batch should explain why it was rejected');
  }
  assert.equal(await count(),before+1);
  assert.equal(await visual.count(),4,'invalid batches must not insert partial results');

  const start=()=>page.evaluate(()=>{fixture.batch=fixture.editor.addMany([fixture.next,fixture.movie])});
  await start();
  await page.selectOption('.tl-fps','30');
  assert.equal(await page.evaluate(()=>fixture.batch),false);
  assert.equal(await count(),before+2);
  assert.deepEqual(await page.evaluate(()=>fixture.changes.at(-1).clips),initial.clips);
  await start();
  assert.equal(await page.evaluate(async()=>{
    const f=fixture;
    f.locked=true;f.probes.at(-1).finish(2);
    const ok=await f.batch;
    f.locked=false;
    return ok;
  }),false,'a switch in progress must block the final append');
  await start();
  assert.equal(await page.evaluate(()=>{
    fixture.sources.story=null;fixture.probes.at(-1).finish(2);
    return fixture.batch;
  }),false,'changed source');
  await start();
  assert.equal(await page.evaluate(()=>{
    fixture.editor.add(fixture.next);
    return fixture.batch;
  }),false,'single-item add supersedes a pending batch');
  assert.equal(await visual.count(),5);
  await start();
  const switched=await page.evaluate(async()=>{
    const f=fixture;
    f.key={};f.editor.load(null);
    const next=f.editor.addMany([f.next]);
    f.probes.at(-1).finish(1);
    delete document.createElement;
    return [await f.batch,await next,f.probes.every(p=>p.released)];
  });
  assert.deepEqual(switched,[false,true,true]);
  assert.equal(await visual.count(),1,'old results must not leak into the next project');
  assert.equal(await count(),before+4);
}

(async()=>{
  const browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-gpu']});
  try{
    const page=await browser.newPage({viewport:{width:1200,height:720}});
    page.setDefaultTimeout(5000);
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await setup(page);
    await checkVersions(page);
    await checkExports(page);
    await checkExportHook(page);
    await checkTrims(page);
    await checkFit(page);
    await checkFrames(page);
    await checkSingleAdds(page);
    await checkBatches(page);
    await checkSegments(page);
    await checkAssembly(page);
    await checkSpeed(page);
    await checkFrameSteps(page);
    await checkFades(page);
    await checkTransitions(page);
    await checkCamera(page);
    await checkRanges(page);
    await checkJoin(page);
    const snapPage=await browser.newPage({viewport:{width:1366,height:768}});
    snapPage.setDefaultTimeout(5000);
    snapPage.on('pageerror',e=>errors.push(e.message));
    await checkMoveSnapping(snapPage);
    await checkFitAll(snapPage);
    await snapPage.close();
    assert.deepEqual(errors,[]);
    console.log('Timeline passed: locate, version locks, edge trimming, cancel, mix, framing, frame capture, frame stepping, speed, fades, transitions, camera, ordered clicks, batches, rough cuts, linked video segments, source ranges, continuation joins and export isolation.');
  }finally{await browser.close()}
})().catch(err=>{console.error(err);process.exitCode=1});
