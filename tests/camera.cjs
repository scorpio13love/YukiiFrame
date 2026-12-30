/** Camera framing from editor to decoded MP4 and project ZIP. Run through tools/test_browser.py. */
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {readFile}=require('node:fs/promises');
const {chromium}=require('playwright');

function ffmpeg(args,input){
  return execFileSync(process.env.YUKII_FFMPEG,['-nostdin','-v','error',...args],
    {input,maxBuffer:8*1024*1024,timeout:30000,windowsHide:true});
}
function panorama(){
  // The canvas is exactly three output apertures wide when fit=cover at 1x.
  return ffmpeg(['-f','lavfi','-i','color=red:s=960x180:r=1:d=1,'+
    'drawbox=x=320:y=0:w=320:h=180:c=lime:t=fill,drawbox=x=640:y=0:w=320:h=180:c=blue:t=fill',
    '-frames:v','1','-c:v','png','-f','image2pipe','pipe:1']);
}
const frames=72, stride=32*18*3;
const start={t:0,x:0,y:.5,zoom:1},end={t:1,x:1,y:.5,zoom:1};
const keys=[start,{t:.5,x:.5,y:.2,zoom:2},end];
function pixels(input){
  return ffmpeg(['-i','pipe:0','-an','-vf','scale=32:18','-fps_mode','passthrough',
    '-pix_fmt','rgb24','-f','rawvideo','pipe:1'],input);
}
function checkFrame(bytes,index,where){
  // Use display-frame time, not elapsed wall time. X sweeps linearly while
  // zoom ramps up and back down across the middle key. Measure the output
  // independently of the app, ignoring pixels close to a color boundary.
  const t=index/(frames-1), aperture=1/(1+2*Math.min(t,1-t));
  const left=(3-aperture)*t;
  const colors=[[255,0,0],[0,255,0],[0,0,255]];
  for(const x of [4,9,14,17,22,27]){
    const source=left+(x+.5)*aperture/32;
    if(Math.abs(source-Math.round(source))<.06)continue;
    const offset=(9*32+x)*3;
    const rgb=[...bytes.subarray(offset,offset+3)],expected=colors[Math.floor(source)];
    assert.ok(expected.every((n,i)=>Math.abs(n-rgb[i])<=22),
      where+' frame '+index+' x='+x+' expected '+expected+' got '+rgb);
  }
}

(async()=>{
  const baseURL=process.env.YUKII_URL;
  assert.ok(baseURL&&/^http:\/\/127\.0\.0\.1:\d+$/.test(baseURL)&&new URL(baseURL).port!=='7821',
    'Use the isolated browser test runner');
  const buffer=panorama();
  const browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-gpu']});
  const page=await browser.newPage({baseURL,viewport:{width:1580,height:1000},serviceWorkers:'block'});
  page.setDefaultTimeout(12000);
  const errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  await page.addInitScript(()=>{window.showSaveFilePicker=undefined;});
  const button=name=>page.getByRole('button',{name,exact:true});
  const dialog=page.locator('#cameraEditor[open]');
  const control=name=>dialog.locator('.cam-'+name);
  const clip=doc=>doc.document.timeline.clips[0];
  const value=async name=>Number(await control(name).inputValue());
  const range=(name,amount)=>control(name).evaluate((el,n)=>{
    el.value=String(n);
    for(const event of ['input','change'])el.dispatchEvent(new Event(event,{bubbles:true}));
  },amount);
  async function save(){
    await page.click('#saved');
    await page.waitForFunction(()=>document.getElementById('saved').textContent==='本机已保存');
    const id=new URL(page.url()).searchParams.get('project');
    const result=await page.request.get('/api/projects/'+id);
    assert.equal(result.status(),200);
    return result.json();
  }
  async function open(){
    await page.click('.tl-visual .tl-clip');
    await page.click('.tl-camera');
    await control('view').waitFor();
    await dialog.locator('.cam-apply:enabled').waitFor();
  }
  async function close(name){
    await control(name).click();
    await dialog.waitFor({state:'hidden'});
  }
  async function preview(indices){
    await page.click('[data-action=first]');
    const track=page.locator('.tl-scroll');
    let n=0;
    for(const i of indices){
      while(n+10<=i){await track.press('Shift+ArrowRight');n+=10;}
      while(n<i){await track.press('ArrowRight');n++;}
      assert.equal(await page.textContent('.tl-counter'),(i+1)+' / '+frames+' 帧');
      const shot=await page.locator('.tl-frame').screenshot({animations:'disabled'});
      checkFrame(pixels(shot),i,'preview');
    }
  }
  try{
    await page.goto('/',{waitUntil:'networkidle'});
    await page.click('#projects');
    await button('空白项目').click();
    await page.waitForSelector('#empty:visible');
    await page.fill('#title','镜头构图 '+Date.now());
    await page.setInputFiles('#file',{name:'panorama.png',mimeType:'image/png',buffer});
    await page.waitForFunction(()=>document.querySelector('.reference img')?.naturalWidth===960);
    await page.click('.reference .toCut');
    const before=await save();

    // Drag on the actual preview, then cancel. No fit or camera state leaks.
    await open();
    assert.equal(await value('progress'),0);
    const box=await control('view').boundingBox();
    await page.mouse.move(box.x+box.width*.5,box.y+box.height*.5);
    await page.mouse.down();
    await page.mouse.move(box.x+box.width*.25,box.y+box.height*.5,{steps:8});
    await page.mouse.up();
    assert.notEqual(await value('x'),50,'dragging the panorama must pan the crop');
    await page.keyboard.press('Control+z');
    assert.equal(await value('x'),50,'one drag is a single local undo step');
    assert.ok(await control('undo').isDisabled());
    await page.keyboard.press('Control+Shift+z');
    assert.notEqual(await value('x'),50);
    await close('cancel');
    assert.deepEqual(clip(await save()),clip(before));

    await open();
    await range('zoom',150);
    await range('y',30);
    await close('apply');
    const still=clip(await save());
    assert.equal(still.fit,'cover');
    assert.deepEqual(still.camera,[{t:0,x:.5,y:.3,zoom:1.5}]);
    await open();
    await control('reset').click();
    await close('apply');
    const centered=clip(await save());
    assert.equal(centered.fit,'cover');
    assert.ok(!('camera' in centered));

    await open();
    await range('x',0);
    await control('end').click();
    await range('x',100);
    await close('apply');
    assert.deepEqual(clip(await save()).camera,[start,end]);
    await open();
    await dialog.locator('.cam-curve select').selectOption('in');
    await range('progress',500);
    assert.equal(await value('x'),25);
    await control('knot').first().focus();
    await page.keyboard.press('Shift+ArrowUp');
    assert.equal(await value('x'),29);
    await close('apply');
    const eased=clip(await save()).camera;
    assert.deepEqual(eased[0].ease,[.1,1/3]);
    await open();
    await dialog.locator('.cam-curve select').selectOption('linear');
    await close('apply');
    await open();
    await control('start').click();
    assert.equal(await value('x'),0);
    await control('end').click();
    assert.equal(await value('x'),100);
    await range('progress',500);
    assert.equal(await value('x'),50);
    await range('zoom',200);
    await range('y',20);
    const marker=await control('movable').boundingBox();
    const width=await control('ticks').evaluate(el=>el.clientWidth);
    await page.mouse.move(marker.x+marker.width/2,marker.y+marker.height/2);
    await page.mouse.down();
    await page.mouse.move(marker.x+marker.width/2+width/4,marker.y+marker.height/2,{steps:12});
    await page.mouse.up();
    assert.ok(Math.abs(await value('progress')-750)<3);
    await control('undo').click();
    assert.equal(await value('progress'),500);
    await control('redo').click();
    assert.ok(Math.abs(await value('progress')-750)<3);
    await control('undo').click();
    await close('apply');
    assert.deepEqual(clip(await save()).camera,keys);
    await page.click('#undo');
    assert.deepEqual(clip(await save()).camera,[start,end],'one apply must be one undo step');
    await page.click('#redo');
    const original=await save();
    assert.deepEqual(clip(original).camera,keys);
    await open();
    await control('reverse').click();
    await control('start').click();
    assert.equal(await value('x'),100);
    for(const pos of [100,200,300,400,600]){
      await range('progress',pos);
      await control('add').click();
    }
    await range('progress',800);
    assert.ok(await control('add').isDisabled());
    await range('zoom',333);
    assert.match(await control('message').innerText(),/8 个关键帧/);
    await control('movable').first().click();
    await control('delete').click();
    assert.equal(await control('mark').count(),7);
    await control('freeze').click();
    assert.equal(await control('mark').count(),1);
    await control('push').click();
    await control('end').click();
    assert.equal(await value('zoom'),140);
    for(const [width,height] of [[320,568],[560,370],[810,640],[1180,760]]){
      await page.setViewportSize({width,height});
      await page.waitForFunction(()=>document.querySelector('.cam-view').clientWidth>50);
      assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1),'horizontal overflow at '+width);
      assert.ok(await dialog.evaluate(el=>el.getBoundingClientRect().bottom<=innerHeight+1));
    }
    await close('cancel');
    await page.setViewportSize({width:1580,height:1000});
    assert.deepEqual(clip(await save()).camera,keys);
    await page.goto('/?project='+original.id+'&timeline=1',{waitUntil:'networkidle'});
    await open();
    await range('progress',500);
    assert.deepEqual(await Promise.all(['x','y','zoom'].map(value)),[50,20,200]);
    await close('cancel');
    await preview([0,18,36,53,71]);

    await page.click('[data-action=export]');
    await page.waitForSelector('.tl-download:visible',{timeout:40000});
    const mp4=await page.request.get(await page.getAttribute('.tl-download','href'));
    assert.equal(mp4.status(),200);
    const raw=pixels(await mp4.body());
    assert.equal(raw.length,frames*stride);
    for(let i=0;i<frames;i++)checkFrame(raw.subarray(i*stride,(i+1)*stride),i,'MP4');
    const saved=await save();
    assert.deepEqual(saved.document.exports[0].sequence.clips[0].camera,keys);

    await page.click('#projects');
    const [zip]=await Promise.all([page.waitForEvent('download'),button('导出项目包').click()]);
    const [picker]=await Promise.all([page.waitForEvent('filechooser'),button('导入项目包').click()]);
    const [response]=await Promise.all([
      page.waitForResponse(r=>r.url().endsWith('/api/bundles')&&r.request().method()==='POST'),
      picker.setFiles({name:zip.suggestedFilename(),mimeType:'application/zip',buffer:await readFile(await zip.path())}),
    ]);
    assert.equal(response.status(),201,await response.text());
    const {id}=await response.json();
    assert.notEqual(id,saved.id);
    await page.waitForFunction(id=>new URL(location.href).searchParams.get('project')===id,id);
    const copy=await save();
    assert.equal(copy.id,id);
    assert.deepEqual(copy.document.timeline,saved.document.timeline);
    await preview([0,36,71]);
    assert.deepEqual(errors,[]);
    console.log('PASS camera drag, static framing, reset, keyframes, undo, preview, decoded MP4 and ZIP migration');
  }finally{await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1});
