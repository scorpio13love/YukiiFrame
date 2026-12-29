/** Follow a real video and an independent sound from import to a rendered cut. */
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
async function fixtures(){
  const dir=await mkdtemp(path.join(tmpdir(),'yukii-mix-'));
  const movie=path.join(dir,'cut.mp4'),sound=path.join(dir,'pulse.wav');
  try{
    const shots=['red','white','white','white'].flatMap(color=>[
      '-f','lavfi','-i','color='+color+':s=320x180:r=24:d=1'
    ]);
    ffmpeg([...shots,'-f','lavfi','-i','sine=frequency=330:duration=4',
      '-filter_complex','[0:v][1:v][2:v][3:v]concat=n=4:v=1:a=0[film]',
      '-map','[film]','-map','4:a','-c:v','libx264','-threads','1','-bf','0',
      '-g','24','-pix_fmt','yuv420p','-c:a','aac','-movflags','+faststart',movie]);
    ffmpeg(['-f','lavfi','-i','sine=frequency=910:duration=4',
      '-af','volume=0:enable=between(t\\,2\\,3)',sound]);
    return [{name:'cut.mp4',mimeType:'video/mp4',buffer:await readFile(movie)},
      {name:'pulse.wav',mimeType:'audio/wav',buffer:await readFile(sound)}];
  }finally{
    for(const f of [movie,sound])await rm(f,{force:true});
    await rmdir(dir);
  }
}

function verify(bytes){
  const raw=ffmpeg(['-i','pipe:0','-an','-vf','scale=16:9','-pix_fmt','gray','-f','rawvideo','pipe:1'],bytes);
  const value=n=>raw[n*144+72];
  assert.equal(raw.length,36*144);
  assert.ok(value(0)<10&&value(6)>110&&value(6)<145&&value(15)>240&&value(35)<40,
    'Unexpected brightness at start, mid-fade, plateau or end');
  const audio=ffmpeg(['-i','pipe:0','-vn','-ac','1','-ar','24000','-f','s16le','pipe:1'],bytes);
  function rms(at){
    let energy=0;
    for(let i=at*24000;i<at*24000+960;i++)energy+=audio.readInt16LE(i*2)**2;
    return Math.sqrt(energy/960);
  }
  assert.ok(rms(.7)>300&&rms(.7)<1600,'Video sound should remain under the silent part of the waveform');
  assert.ok(rms(.01)<rms(.4)/4&&rms(1.45)<rms(1.06)/4,'Audio should fade at both ends');
}

(async()=>{
  const baseURL=process.env.YUKII_URL;
  assert.ok(baseURL&&new URL(baseURL).port!=='7821','Use the isolated runner');
  const [movie,sound]=await fixtures();
  const browser=await chromium.launch({channel:'chrome',headless:true});
  const page=await browser.newPage({baseURL,viewport:{width:1580,height:1000},serviceWorkers:'block'});
  const errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  page.setDefaultTimeout(12000);
  async function save(){
    await page.click('#saved');
    await page.waitForFunction(()=>document.getElementById('saved').textContent==='本机已保存');
    const key=new URL(page.url()).searchParams.get('project');
    const result=await page.request.get('/api/projects/'+key);
    assert.equal(result.status(),200);
    return result.json();
  }
  async function edit(field,value){
    await field.fill(String(value));
    await field.press('Tab');
  }
  async function trim(volume){
    await edit(page.getByLabel('入点 (秒)'),1);
    await page.getByLabel('播放速度').selectOption('2');
    await edit(page.locator('.tl-volume'),volume);
    await edit(page.locator('.tl-fade-in'),.5);
    await edit(page.locator('.tl-fade-out'),.5);
  }
  try{
    await page.goto('/',{waitUntil:'networkidle'});
    await page.click('#projects');
    await page.getByText('空白项目',{exact:true}).click();
    await page.waitForSelector('#empty:visible');
    await page.fill('#title','胶片与混音 '+Date.now());
    await page.setInputFiles('#file',movie);
    await page.waitForFunction(()=>document.querySelector('.reference video')?.readyState>=1);
    await page.click('.reference .toCut');
    await page.waitForSelector('.tl-visual .tl-preview .tl-film');
    await page.click('.tl-visual .tl-clip');
    await page.locator('.tl-mute input').uncheck();
    await trim(40);
    await page.setInputFiles('#file',sound);
    await page.waitForFunction(()=>document.querySelector('.reference audio')?.readyState>=1);
    await page.locator('.reference .toCut').last().click();
    await page.waitForSelector('.tl-audio .tl-preview .tl-wave');
    await page.click('.tl-audio .tl-clip');
    await edit(page.getByLabel('位置 (秒)'),0);
    await trim(65);
    const project=await save();
    const response=page.waitForResponse(r=>r.url().endsWith('/api/waveform'));
    await page.goto('/?project='+project.id+'&timeline=1',{waitUntil:'networkidle'});
    const peaks=await response;
    assert.equal(peaks.status(),200);
    const {start,duration}=peaks.request().postDataJSON();
    assert.equal(start,1);
    assert.equal(duration,3);
    const data=(await peaks.json()).peaks;
    assert.ok(data[5]>.09&&data[Math.floor(data.length/2)]<.001&&data.at(-5)>.09);
    await page.waitForSelector('.tl-audio .tl-preview .tl-wave');
    const pixel=await page.locator('.tl-film').first().evaluate(el=>[...el.getContext('2d').getImageData(20,10,1,1).data]);
    assert.ok(pixel.every(x=>x>235),'Trimmed red frame should not be in the filmstrip');
    assert.equal(await page.locator('.tl-fade-start').count(),2);
    assert.equal(await page.locator('.tl-fade-end').count(),2);
    await page.click('[data-action=first]');
    await page.locator('.tl-scroll').focus();
    for(let i=0;i<6;i++)await page.keyboard.press('ArrowRight');
    const preview=await page.locator('.tl-frame video').evaluate(v=>[Number(v.style.opacity),v.volume]);
    assert.ok(Math.abs(preview[0]-.5)<.005&&Math.abs(preview[1]-.2)<.005);
    await page.click('[data-action=export]');
    await page.waitForSelector('.tl-download:visible',{timeout:40000});
    const result=await page.request.get(await page.getAttribute('.tl-download','href'));
    assert.equal(result.status(),200);
    verify(await result.body());
    const {sequence}=(await save()).document.exports[0];
    for(const [clip,volume] of [[sequence.clips[0],.4],[sequence.audio[0],.65]]){
      assert.equal(clip.volume,volume);
      assert.equal(clip.fadeIn,.5);
      assert.equal(clip.fadeOut,.5);
      assert.equal(clip.speed,2);
      assert.equal(clip.duration,1.5);
    }
    assert.deepEqual(errors,[]);
    console.log('PASS real filmstrip, trimmed audio peaks, preview, persistence and decoded MP4 mix');
  }finally{
    await browser.close();
  }
})().catch(err=>{console.error(err);process.exitCode=1});
