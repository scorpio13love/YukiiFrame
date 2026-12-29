/** Run via tools/test_browser.py with a disposable project directory. */
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {readFile}=require('node:fs/promises');
const {chromium}=require('playwright');

function ffmpeg(args,input){
  return execFileSync(process.env.YUKII_FFMPEG,['-nostdin','-v','error',...args],
    {input,maxBuffer:8*1024*1024,timeout:30000,windowsHide:true});
}
const stride=64*36*3;
const decode=buffer=>ffmpeg(['-i','pipe:0','-an','-vf','scale=36:64','-pix_fmt','rgb24',
    '-fps_mode','passthrough','-f','rawvideo','pipe:1'],buffer);
function sample(raw,frame,x,y,expected){
  const off=stride*frame+(y*36+x)*3,got=Array.from(raw.subarray(off,off+3));
  assert.ok(expected.every((n,i)=>Math.abs(got[i]-n)<22),
    'frame '+frame+' at '+x+','+y+' expected '+expected+' got '+got);
}

(async()=>{
  const baseURL=process.env.YUKII_URL;
  assert.ok(baseURL&&/^http:\/\/127\.0\.0\.1:\d+$/.test(baseURL)&&new URL(baseURL).port!=='7821');
  const browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-gpu']});
  const page=await browser.newPage({baseURL,viewport:{width:1580,height:1000},serviceWorkers:'block'});
  page.setDefaultTimeout(12000);
  const errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  const tracks=page.locator('.tl-overlay-track .tl-clip');
  const action=key=>page.locator('#timeline [data-action='+key+']').click();
  const field=key=>page.locator('.tl-overlay-props input[data-field='+key+']');
  const set=async(key,value)=>{
    await field(key).fill(String(value));
    await field(key).press('Enter');
    assert.equal(Number(await field(key).inputValue()),value);
  };
  const count=n=>page.waitForFunction(n=>document.querySelectorAll('.tl-overlay-track .tl-clip').length===n,n);
  async function save(){
    await page.click('#saved');
    await page.waitForFunction(()=>document.getElementById('saved').textContent==='本机已保存');
    const id=new URL(page.url()).searchParams.get('project');
    return (await page.request.get('/api/projects/'+id)).json();
  }
  async function drag(locator,dx,dy,cancel=false){
    await locator.scrollIntoViewIfNeeded();
    const {x,y,width,height}=await locator.boundingBox();
    await page.mouse.move(x+width/2,y+height/2);
    await page.mouse.down();
    await page.mouse.move(x+width/2+dx,y+height/2+dy,{steps:5});
    if(cancel)await page.keyboard.press('Escape');
    await page.mouse.up();
  }
  try{
    await page.goto('/',{waitUntil:'networkidle'});
    await page.click('#projects');
    await page.getByRole('button',{name:'空白项目',exact:true}).click();
    await page.waitForSelector('#empty:visible');
    const stills=await page.evaluate(()=>['blue','red'].map(color=>{
      const canvas=document.createElement('canvas');
      canvas.width=320;canvas.height=180;
      const ctx=canvas.getContext('2d');
      ctx.fillStyle=color;
      ctx.fillRect(0,0,color==='red'?160:320,180);
      return {color,bytes:canvas.toDataURL().split(',')[1]};
    }));
    await page.setInputFiles('#file',stills.map(({color,bytes})=>({
      name:color+'.png',mimeType:'image/png',buffer:Buffer.from(bytes,'base64')
    })));
    const node=name=>page.locator('.reference').filter({hasText:name+'.png'});
    await node('blue').locator('.toCut').click();
    await node('red').locator('h2').click({button:'right'});
    await page.locator('#menu').getByText('添加画中画',{exact:true}).click();
    await count(1);
    await page.selectOption('.tl-size','720 × 1280');
    await page.click('.tl-visual .tl-clip');
    await page.selectOption('.tl-fit','cover');
    await tracks.first().click();
    await set('scale',50);
    await page.click('.tl-overlay-presets [data-position=nw]');
    await action('first');
    await action('addCaption');
    await page.fill('.tl-caption-text','Look up');
    await action('saveCaption');
    await action('first');
    const bar=page.locator('.tl-range-bar');
    const range=()=>bar.evaluate(el=>({first:+el.dataset.first,end:+el.dataset.end}));
    const go=async key=>{await page.focus('.tl-scroll');await page.keyboard.press(key)};
    await page.selectOption('.tl-fps','60');
    await action('rangeEdit');
    await page.fill('.tl-range-first','180');
    await action('rangeApply');
    await page.selectOption('.tl-fps','24');
    assert.deepEqual(await range(),{first:71,end:72});
    await action('rangePlay');
    await page.waitForFunction(()=>document.querySelector('.tl-counter').textContent==='72 / 72 帧');
    await action('rangePlay');
    await action('rangeClear');
    await action('first');
    await go('Shift+ArrowRight');
    await go('i');
    assert.deepEqual(await range(),{first:10,end:72});
    await go('Shift+ArrowRight');
    await go('o');
    assert.deepEqual(await range(),{first:10,end:21});
    await action('rangeEdit');
    await page.fill('.tl-range-first','13');
    await page.fill('.tl-range-last','36');
    await action('rangeApply');
    const wanted={first:12,end:36};
    assert.deepEqual(await range(),wanted);
    const left=bar.locator('[data-side=left]');
    await drag(left,26,0,true);
    assert.deepEqual(await range(),wanted);
    await drag(left,26,0);
    assert.ok((await range()).first>12);
    await page.click('#undo');
    assert.deepEqual(await range(),wanted);
    await page.selectOption('.tl-fps','30');
    assert.deepEqual(await range(),{first:15,end:45});
    await page.click('#undo');
    assert.deepEqual(await range(),wanted);
    await bar.locator('[data-side=right]').click();
    assert.match(await page.textContent('.tl-counter'),/^36 \/ 72/);
    await action('rangePlay');
    await page.waitForFunction(()=>document.querySelector('[data-action=rangePlay]').ariaPressed==='true'&&
      parseInt(document.querySelector('.tl-counter').textContent)<30);
    await action('rangePlay');
    assert.equal(await page.getAttribute('[data-action=rangePlay]','aria-pressed'),'false');
    await left.click();
    assert.match(await page.textContent('.tl-counter'),/^13 \/ 72/);
    await page.route('**/api/jobs',route=>{
      if(route.request().method()==='GET')return route.continue();
      errors.push('Unexpected inference request');
      return route.abort();
    });
    await page.route('**/api/frames?*',route=>route.fulfill({status:429,json:{error:'稍后重试'}}),{times:1});
    await action('rangeFrame');
    await page.waitForSelector('.cf-retry:visible');
    assert.equal(await page.textContent('.cf-status'),'稍后重试');
    await page.click('.cf-retry');
    async function png(){
      await page.waitForSelector('.cf-pin:enabled');
      const [file]=await Promise.all([page.waitForEvent('download'),page.click('.cf-download')]);
      assert.equal(file.suggestedFilename(),'YukiiFrame-00013.png');
      const bytes=await readFile(await file.path());
      assert.deepEqual([bytes.readUInt32BE(16),bytes.readUInt32BE(20)],[720,1280]);
      return decode(bytes);
    }
    const composed=await png();
    sample(composed,0,4,4,[255,0,0]);
    await page.uncheck('.cf-overlays');
    const subtitled=await png();
    sample(subtitled,0,4,4,[0,0,255]);
    await page.uncheck('.cf-captions');
    const clean=await png();
    assert.ok(!subtitled.equals(clean));
    await page.click('.cf-branch');
    await page.waitForSelector('.composite',{state:'detached'});
    const shot=(await save()).document;
    assert.equal(shot.nodes.length,5);
    assert.equal(shot.groups.length,1);
    assert.equal(shot.nodes.find(n=>n.video).video_size,'576x1024');
    assert.deepEqual(shot.nodes.find(n=>n.frameSource).frameSource.composition,
      {index:12,width:720,height:1280,fps:24,captions:false,overlays:false});
    assert.equal(shot.timeline.overlays.length,1);
    assert.equal(shot.timeline.captions[0].text,'Look up');
    await page.click('#undo');
    assert.equal((await save()).document.nodes.length,2);
    await page.click('#redo');
    async function movie(key,length){
      const prev=await page.getAttribute('.tl-download','href');
      await action(key);
      await page.waitForFunction(prev=>{
        const d=document.querySelector('.tl-download');
        return !d.hidden&&d.getAttribute('href')!==prev;
      },prev,{timeout:40000});
      const mp4=await page.request.get(await page.getAttribute('.tl-download','href'));
      const raw=decode(await mp4.body());
      assert.equal(raw.length,length*stride);
      sample(raw,0,4,4,[255,0,0]);
    }
    await movie('rangeExport',24);
    await movie('export',72);
    const seq=(await save()).document;
    assert.deepEqual(seq.timeline.workArea,wanted);
    assert.deepEqual(seq.exports[1].sequence.workArea,wanted);
    assert.equal(seq.exports[0].sequence.workArea,undefined);
    await action('rangeClear');
    await page.click('#history');
    await page.click('.export-history');
    const partial=page.locator('#panel .item').filter({hasText:'区间'});
    await partial.getByText('恢复剪辑快照').click();
    await page.waitForSelector('.tl-range-bar:visible');
    assert.deepEqual(await range(),wanted);
    await page.click('#history');
    await page.click('.export-history');
    // The history panel can close or redraw while copying a larger film.
    let resume;
    const hold=new Promise(resolve=>{resume=resolve;});
    await page.route('**/exports/*/asset',async route=>{
      const response=await route.fetch();
      await hold;
      await route.fulfill({response});
    },{times:1});
    await partial.locator('.export-reuse').click();
    await page.click('#panel [title="关闭"]');
    resume();
    await page.waitForSelector('.reference video');
    const original=await save();
    const reused=original.document.nodes.find(n=>n.asset?.kind==='video');
    assert.match(reused.asset.url,/^\/api\/assets\/[a-f0-9]{64}$/);
    assert.equal(decode(await (await page.request.get(reused.asset.url)).body()).length,24*stride);
    assert.equal(original.document.nodes.length,6);
    const zip=await page.request.get('/api/projects/'+original.id+'/bundle?version='+original.version);
    assert.equal(zip.status(),200);
    const res=await page.request.post('/api/bundles',{data:await zip.body(),headers:{'Content-Type':'application/zip'}});
    assert.equal(res.status(),201,await res.text());
    const copy=await res.json();
    assert.notEqual(copy.id,original.id);
    await page.goto('/?project='+copy.id+'&timeline=1',{waitUntil:'networkidle'});
    await page.waitForSelector('.tl-range-bar:visible');
    assert.deepEqual(await range(),wanted);
    const reopened=(await save()).document;
    assert.deepEqual(reopened.timeline,original.document.timeline);
    assert.equal(reopened.nodes.length,6);
    await action('close');
    assert.equal(await page.locator('.tl-overlay-stack video').count(),0);
    assert.deepEqual(errors,[]);
    console.log('PASS range, loop, composite PNG, clean SVD branch, MP4 reuse, restore and ZIP');
  }catch(error){
    if(errors.length)console.error(errors);
    throw error;
  }finally{await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1});
