/** Run via tools/test_browser.py with a disposable project directory. */
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {mkdtemp,readFile,rm,rmdir}=require('node:fs/promises');
const {tmpdir}=require('node:os');
const path=require('node:path');
const {chromium}=require('playwright');

function ffmpeg(args,input){
  return execFileSync(process.env.YUKII_FFMPEG,['-nostdin','-v','error',...args],
    {input,maxBuffer:8*1024*1024,timeout:30000,windowsHide:true});
}
async function video(){
  const dir=await mkdtemp(path.join(tmpdir(),'yukii-overlay-')),file=path.join(dir,'lime.mp4');
  try{
    ffmpeg(['-f','lavfi','-i','color=lime:s=320x180:r=24:d=2',
      '-c:v','libx264','-threads','1','-bf','0','-pix_fmt','yuv420p','-movflags','+faststart',file]);
    return {name:'lime.mp4',mimeType:'video/mp4',buffer:await readFile(file)};
  }finally{await rm(file,{force:true});await rmdir(dir);}
}
const stride=64*36*3;
const decode=buffer=>ffmpeg(['-i','pipe:0','-an','-vf','scale=64:36','-pix_fmt','rgb24',
    '-fps_mode','passthrough','-f','rawvideo','pipe:1'],buffer);
function sample(raw,frame,x,y,expected){
  const off=stride*frame+(y*64+x)*3,got=Array.from(raw.subarray(off,off+3));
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
    await page.waitForSelector('.tl-overlay-transform:visible');
    assert.match(await page.textContent('.tl-overlay-props .tl-source'),/已锁定/);
    const outline=page.locator('.tl-overlay-transform');
    await drag(outline,-40,-24,true);
    assert.equal(await field('x').inputValue(),'95');
    await drag(outline,-40,-24);
    assert.ok(Number(await field('x').inputValue())<90);
    await drag(outline.locator('[data-corner=nw]'),-22,-12);
    assert.ok(Number(await field('scale').inputValue())>32);
    await page.click('#undo');
    assert.equal((await save()).document.timeline.overlays[0].scale,.32);
    await page.click('#redo');
    await tracks.first().click();
    await set('scale',50);
    await page.click('.tl-overlay-presets [data-position=nw]');
    await set('opacity',50);
    await set('fadeIn',.5);
    await action('first');
    await action('addOverlay');
    const [chooser]=await Promise.all([page.waitForEvent('filechooser'),page.click('#panel .lib-import')]);
    await chooser.setFiles(await video());
    await count(2);
    assert.equal(await page.locator('.reference').count(),2);
    await drag(tracks.last().locator('[data-trim=left]'),20,0);
    assert.ok(Number(await field('start').inputValue())>0);
    await drag(tracks.last(),25,0);
    assert.ok(Number(await field('at').inputValue())>Number(await field('start').inputValue()));
    await set('duration',1);
    await set('start',.25);
    await set('at',.5);
    await set('scale',50);
    await page.click('.tl-overlay-presets [data-position=nw]');
    await action('overlayDown');
    await action('overlayUp');
    await action('overlayDown');
    const seek=async()=>{
      await page.locator('.tl-visual .tl-clip').click({position:{
        x:(await page.locator('.tl-visual .tl-clip').boundingBox()).width/3,y:18
      }});
      await page.waitForFunction(()=>{
        const v=document.querySelector('.tl-overlay-stack video');
        return v?.muted&&v.paused&&v.readyState>=2&&!v.seeking&&Math.abs(v.currentTime-.75)<.04;
      });
    };
    await seek();
    // Half-transparent red on the left, clear on the right, with green below both.
    const shot=decode(await page.locator('.tl-frame').screenshot());
    sample(shot,0,8,9,[128,128,0]);
    sample(shot,0,24,9,[0,255,0]);
    sample(shot,0,48,9,[0,0,255]);
    await action('play');
    await page.waitForFunction(()=>document.querySelector('.tl-overlay-stack video')?.paused===false);
    await action('play');
    await action('first');
    await tracks.first().click();
    await action('overlayDelete');
    await count(1);
    await page.click('#assets');
    await page.locator('.lib-card').filter({hasText:'lime.mp4'}).locator('.lib-overlay').click();
    await count(2);
    await page.click('#undo');
    await count(1);
    await page.click('#undo');
    await count(2);
    await action('export');
    await page.waitForSelector('.tl-download:visible',{timeout:40000});
    const mp4=await page.request.get(await page.getAttribute('.tl-download','href'));
    const raw=decode(await mp4.body());
    assert.equal(raw.length,72*stride);
    sample(raw,6,8,9,[64,0,191]);
    sample(raw,24,8,9,[128,128,0]);
    sample(raw,24,24,9,[0,255,0]);
    sample(raw,24,48,9,[0,0,255]);
    sample(raw,48,8,9,[128,0,128]);
    sample(raw,48,24,9,[0,0,255]);
    const original=await save();
    const seq=original.document.timeline;
    assert.equal(seq.clips.length,1);
    assert.deepEqual(seq.overlays.map(c=>c.kind),['video','image']);
    assert.deepEqual(seq.overlays,original.document.exports[0].sequence.overlays);
    const zip=await page.request.get('/api/projects/'+original.id+'/bundle?version='+original.version);
    assert.equal(zip.status(),200);
    const res=await page.request.post('/api/bundles',{data:await zip.body(),headers:{'Content-Type':'application/zip'}});
    assert.equal(res.status(),201,await res.text());
    const copy=await res.json();
    assert.notEqual(copy.id,original.id);
    await page.goto('/?project='+copy.id+'&timeline=1',{waitUntil:'networkidle'});
    await count(2);
    await seek();
    assert.deepEqual((await save()).document.timeline,seq);
    await action('close');
    assert.equal(await page.locator('.tl-overlay-stack video').count(),0);
    assert.deepEqual(errors,[]);
    console.log('PASS picture-in-picture import, drag, trim, order, undo, alpha, video sync, MP4 and ZIP');
  }catch(error){
    if(errors.length)console.error(errors);
    throw error;
  }finally{await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1});
