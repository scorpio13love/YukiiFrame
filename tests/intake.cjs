// Exercise a real desktop launch against the runner's isolated HTTP server.
// Only window creation is replaced so that Playwright can drive the new tab.
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const fs=require('node:fs/promises');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const {chromium}=require('playwright');

const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
const image=(name,buffer=png)=>({name,mimeType:'image/png',buffer});

async function launch(baseURL){
  const dir=await fs.mkdtemp(join(tmpdir(),'yukii-intake-'));
  const files=['镜头 10.png','镜头 2.mp4','现场声.wav'].map(name=>join(dir,name));
  const [still,movie,sound]=files;
  const config={windowsHide:true,timeout:30000,encoding:'utf8'};
  try{
    await fs.writeFile(still,png);
    const ffmpeg=(...args)=>execFileSync(process.env.YUKII_FFMPEG,['-v','error','-f','lavfi','-i',...args],config);
    ffmpeg('color=c=navy:s=320x180:r=24:d=1','-pix_fmt','yuv420p','-c:v','libx264','-threads','1','-movflags','+faststart',movie);
    ffmpeg('sine=frequency=400:duration=2',sound);
    const result=execFileSync(process.env.YUKII_PYTHON,['-X','utf8','-c',[
      'import sys,launch,tempfile',
      'from unittest.mock import patch',
      'from pathlib import Path',
      "with tempfile.TemporaryDirectory() as tmp, patch.object(launch,'open_studio') as opener:",
      ' launch.BASE=Path(tmp)',
      " if launch.main(['--browser', '--port', *sys.argv[1:]]) != 0: sys.exit(1)",
      ' print(opener.call_args.args[1])'
    ].join('\n'),new URL(baseURL).port,...files,still],config);
    return new URL(result.trim().split('\n').at(-1));
  }finally{
    for(const file of files)await fs.rm(file,{force:true});
    await fs.rmdir(dir);
  }
}

(async()=>{
  const baseURL=process.env.YUKII_URL;
  assert.ok(baseURL&&new URL(baseURL).port!=='7821','Use the isolated runner');
  const url=await launch(baseURL);
  assert.equal(url.origin,baseURL);
  assert.equal(url.searchParams.get('roughcut'),'1');
  const id=url.searchParams.get('project');
  assert.match(id,/^[a-f0-9]{32}$/);
  const browser=await chromium.launch({channel:'chrome',headless:true});
  const page=await browser.newPage({baseURL,viewport:{width:1660,height:1000},serviceWorkers:'block'});
  page.setDefaultTimeout(10000);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const count=(selector,n)=>page.waitForFunction(([s,n])=>document.querySelectorAll(s).length===n,[selector,n]);
  const nodes=n=>count('.reference',n);
  const tracks=n=>count('.tl-visual .tl-clip,.tl-audio .tl-clip',n);
  async function project(){
    const reply=await page.request.get('/api/projects/'+id);
    assert.equal(reply.status(),200);
    return (await reply.json()).document;
  }
  try{
    const doc=await project();
    assert.equal(doc.assets.length,3);
    assert.deepEqual(doc.nodes.map(n=>n.asset.kind),['image','video','audio','image']);
    assert.equal(doc.nodes[0].asset.url,doc.nodes[3].asset.url);
    assert.ok(!JSON.stringify(doc).includes('yukii-intake-'));
    await page.goto(url.href,{waitUntil:'networkidle'});
    await page.waitForSelector('#roughcut[open]');
    assert.ok(!new URL(page.url()).searchParams.has('roughcut'));
    assert.deepEqual(await page.locator('.rc-item').evaluateAll(rows=>rows.map(r=>r.dataset.node)),doc.nodes.map(n=>n.id));
    await page.click('.rc-match');
    assert.equal(await page.inputValue('.rc-duration'),'0.5');
    assert.match(await page.textContent('.rc-summary'),/本批画面 2 秒.*音频 2 秒.*时长一致/);
    await page.fill('.rc-duration','1.25');
    assert.match(await page.textContent('.rc-summary'),/画面长 1.5 秒/);
    await page.selectOption('.rc-fit','cover');
    await page.click('.rc-submit');
    await page.waitForSelector('#roughcut',{state:'hidden'});
    await tracks(4);
    await page.click('#saved');
    await page.waitForFunction(()=>document.getElementById('saved').textContent==='本机已保存');
    const {clips,audio}=(await project()).timeline;
    assert.deepEqual(clips.map(c=>c.duration),[1.25,1,1.25]);
    assert.deepEqual(clips.map(c=>c.originNodeId),[0,1,3].map(i=>doc.nodes[i].id));
    assert.ok(clips.every(c=>c.fit==='cover'));
    assert.equal(audio[0].at,0);
    assert.equal(audio[0].originNodeId,doc.nodes[2].id);
    await page.click('#undo');
    await tracks(0);
    await page.click('#redo');
    await tracks(4);
    await page.click('#saved');
    await page.waitForFunction(()=>document.getElementById('saved').textContent==='本机已保存');
    await page.reload({waitUntil:'networkidle'});
    assert.equal(await page.locator('#roughcut[open]').count(),0);
    await nodes(4);
    if(await page.isHidden('#timeline'))await page.click('#cut');
    await tracks(4);

    // A rough cut appends a separate group. Its first clip stays a hard cut
    // and the audio length match must account for both internal overlaps.
    await page.click('#assemble');
    await page.selectOption('.rc-transition','dissolve');
    await page.fill('.rc-seconds','1');
    await page.click('.rc-submit');
    await page.waitForSelector('.rc-error:visible');
    await tracks(4);
    await page.fill('.rc-seconds','0.25');
    await page.click('.rc-match');
    assert.equal(await page.inputValue('.rc-duration'),'0.75');
    assert.match(await page.textContent('.rc-summary'),/已扣除转场 0.5 秒.*时长一致/);
    await page.click('.rc-submit');
    await tracks(8);
    await count('.tl-transition-band',2);
    await page.click('#saved');
    await page.waitForFunction(()=>document.getElementById('saved').textContent==='本机已保存');
    const combined=(await project()).timeline;
    assert.deepEqual(combined.clips.map(c=>c.transition?.duration),[undefined,undefined,undefined,undefined,.25,.25]);
    assert.equal(combined.audio[1].at,3.5);
    await page.click('#undo');
    await tracks(4);
    await count('.tl-transition-band',0);

    const sent=[];
    let release;
    await page.route('**/api/assets',async route=>{
      const name=decodeURIComponent(route.request().headers()['x-file-name']);
      sent.push(name);
      if(name==='重试.png'&&sent.length===2)return route.fulfill({status:503,json:{error:'测试重试'}});
      if(name==='等待.png'||name==='首批.png')await new Promise(resolve=>{release=resolve;});
      await route.continue();
    });
    await page.setInputFiles('#file',[image('第一.png'),image('重试.png'),image('第三.png')]);
    await page.waitForSelector('#importQueue .in-retry');
    assert.match(await page.textContent('.in-failures'),/重试.png.*测试重试/);
    await nodes(4);
    await page.click('.in-retry');
    await nodes(7);
    assert.deepEqual(sent,['第一.png','重试.png','第三.png','重试.png']);
    await page.click('#selection .roughcut');
    await count('.rc-item',3);
    await page.click('.rc-cancel');
    await tracks(4);
    await page.click('#undo');
    await nodes(4);
    await page.setInputFiles('#file',[image('正常.png'),image('坏图.png',Buffer.from('bad'))]);
    await page.click('.in-keep');
    await nodes(5);
    await page.click('#undo');
    await nodes(4);

    const drop=name=>page.locator('#timeline').evaluate((target,[name,encoded])=>{
      const dataTransfer=new DataTransfer();
      dataTransfer.items.add(new File([Uint8Array.from(atob(encoded),c=>c.charCodeAt(0))],name,{type:'image/png'}));
      for(const type of ['dragover','drop'])target.dispatchEvent(new DragEvent(type,{dataTransfer,bubbles:true,cancelable:true}));
    },[name,png.toString('base64')]);
    const first=page.waitForRequest('**/api/assets');
    await drop('首批.png');
    await first;
    await drop('次批.png');
    release();
    await page.waitForSelector('#roughcut[open]');
    await count('.rc-item',1);
    assert.ok(!sent.includes('次批.png'));
    await nodes(5);
    await page.click('.rc-cancel');
    await nodes(6);
    await page.waitForSelector('#roughcut[open]');
    await count('.rc-item',1);
    assert.ok(sent.includes('次批.png'));
    await page.click('.rc-cancel');
    await page.click('#undo');
    await nodes(5);
    await tracks(4);
    await page.click('#undo');
    await nodes(4);

    for(const switchProject of [false,true]){
      release=null;
      const request=page.waitForRequest('**/api/assets');
      await page.setInputFiles('#file',[image('等待.png')]);
      await request;
      await page.waitForSelector('.in-cancel');
      if(switchProject){
        await page.setInputFiles('#file',[image('排队.png')]);
        await page.click('#projects');
        await page.getByText('空白项目',{exact:true}).click();
        await page.waitForSelector('#empty:visible');
      }else await page.click('.in-cancel');
      await page.waitForSelector('#importQueue',{state:'hidden'});
      release();
      await page.waitForLoadState('networkidle');
      await nodes(switchProject?0:4);
    }
    assert.ok(!sent.includes('排队.png'));
    assert.deepEqual(errors,[]);
    console.log('Desktop media launch, ordered rough cut, retry, partial import, drop and cancellation OK');
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
