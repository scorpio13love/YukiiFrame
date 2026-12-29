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
        '<link rel="stylesheet" href="/timeline.css"><script src="/timeline.js"></script>' +
        '<body><div id="timeline"></div></body>',
    });
    const file = url.pathname.slice(1);
    if (!['studio.css','timeline.css','timeline.js'].includes(file)) return route.abort();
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
      f.requests.push({url,method:init.method,body:JSON.parse(init.body)});
      return new Promise(resolve=>{
        f.finish=()=>resolve(Response.json({status:'done',url:'/fixture.mp4'}));
      });
    };
    f.editor=window.createTimeline({
      host:document.getElementById('timeline'),
      change:doc=>f.changes.push(doc), notify:msg=>f.messages.push(msg),
      resolve:id=>f.sources[id]||null, locate:id=>f.located.push(id),
      projectKey:()=>f.key, onExport:(url,snapshot)=>f.exports.push({url,snapshot}),
    });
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
  for (const width of [320,390,640,768,1200]) {
    await page.setViewportSize({width,height:720});
    const overlaps=await page.evaluate(()=>{
      const selectors='.tl-top button,.tl-top select,.tl-top time,.tl-top a,.tl-props button,.tl-props label';
      const boxes=Array.from(document.querySelectorAll(selectors),el=>({
        name:el.title||el.className||el.textContent, rect:el.getBoundingClientRect(),
      })).filter(box=>box.rect.width>0);
      const result=[];
      for(const [index,{name,rect:a}] of boxes.entries()){
        if(a.left<0||a.right>innerWidth+1||a.bottom>innerHeight+1)result.push(name);
        for(const {name:other,rect:b} of boxes.slice(index+1)){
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

(async()=>{
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
    const page=await browser.newPage({viewport:{width:1200,height:720}});
    page.setDefaultTimeout(5000);
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await setup(page);
    await checkVersions(page);
    await checkExports(page);
    assert.deepEqual(errors,[]);
    console.log('Timeline passed: locate, source removal, version locks, trim and mix, export snapshots, project isolation.');
  }finally{await browser.close()}
})().catch(err=>{console.error(err);process.exitCode=1});
