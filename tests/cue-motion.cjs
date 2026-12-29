/** Mixed rough cut with an attached SRT in the isolated browser runner. */
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {mkdtemp,readFile,rm,rmdir}=require('node:fs/promises');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const {chromium}=require('playwright');

function ffmpeg(args,input){
  return execFileSync(process.env.YUKII_FFMPEG||'ffmpeg',['-nostdin','-v','error',...args],
    {input,windowsHide:true,timeout:30000,maxBuffer:10*1024*1024});
}

const cues=[[125,250,'引子 Intro'],[500,1000,'朝霞 Dawn'],[1710,2850,'海湾 Cove'],[3960,4750,'暮色 Dusk']];
async function fixture(page){
  const {createDocument,uid}=await import('../web/graph.js');
  const dir=await mkdtemp(join(tmpdir(),'yukii-cue-motion-'));
  const paths=['lead.png','shot1.png','shot3.png','shot2.mp4','tone.wav'].map(name=>join(dir,name));
  const [intro,red,black,movie,sound]=paths;
  try{
    // The 99-frame video changes color and pitch at source frame 48.
    const input=source=>['-f','lavfi','-i',source];
    const still=(index,path)=>['-map',index+':v','-frames:v','1','-threads','1',path];
    ffmpeg([
      ...input('color=black:s=160x90'),...input('color=red:s=320x180'),...input('color=black:s=320x180'),
      ...input("color=blue:s=320x180:r=24:d=4.125,drawbox=c=magenta:t=fill:enable='gte(n,48)'"),
      ...input("aevalsrc='0.15*sin(2*PI*t*if(lt(t,2),400,800))':s=48000:d=4.125"),
      ...input('sine=frequency=1200:sample_rate=48000:duration=0.875'),
      ...still(0,intro),...still(1,red),...still(2,black),
      '-map','3:v','-map','4:a','-c:v','libx264','-threads','1','-bf','0','-pix_fmt','yuv420p',
      '-c:a','aac','-movflags','+faststart',movie,'-map','5:a',sound
    ]);
    async function post(route,data,headers){
      const reply=await page.request.post('/api/'+route,{data,headers});
      assert.ok(reply.ok(),await reply.text());
      return reply.json();
    }
    const doc=createDocument(true);
    const lead=await post('assets',await readFile(intro),{'Content-Type':'image/png','X-File-Name':'lead.png'});
    doc.assets.push(lead);
    doc.timeline={width:1280,height:720,fps:24,audio:[],
      clips:[{id:uid(),kind:'image',assetId:lead.id,url:lead.url,name:lead.name,start:0,duration:.5}],
      captions:[{id:uid(),start:.125,end:.375,text:'序幕 Lead',position:'bottom',style:'plain'}]};
    const {id}=await post('projects',{title:'Mixed cues',document:doc});
    await page.goto('/?project='+id+'&timeline=1',{waitUntil:'networkidle'});
    const time=ms=>'00:00:0'+Math.floor(ms/1000)+','+String(ms%1000).padStart(3,'0');
    const srt=cues.map(([a,b,line],i)=>[i+1,time(a)+' --> '+time(b),line].join('\n')).join('\n\n');
    // Put the audio between two visuals. It must not occupy a cue slot.
    const file=async(name,mimeType,path)=>({name,mimeType,buffer:await readFile(path)});
    await page.setInputFiles('#file',[
      await file('shot1.png','image/png',red),await file('tone.wav','audio/wav',sound),
      await file('shot3.png','image/png',black),await file('shot2.mp4','video/mp4',movie),
      {name:'四句.srt',mimeType:'application/x-subrip',buffer:Buffer.from(srt)}
    ]);
    return {id,before:doc.timeline};
  }finally{
    for(const path of paths)await rm(path,{force:true});
    await rmdir(dir);
  }
}

function checkAudio(movie){
  const pcm=ffmpeg(['-i','pipe:0','-vn','-ac','1','-ar','24000','-f','s16le','pipe:1'],movie);
  function tone(time,hz){
    let x=0,y=0;
    const start=Math.round(time*24000)-1200;
    for(let i=0;i<2400;i++){
      const value=pcm.readInt16LE(2*(start+i)),phase=2*Math.PI*hz*i/24000;
      x+=value*Math.cos(phase);
      y+=value*Math.sin(phase);
    }
    return Math.hypot(x,y)/1200;
  }
  assert.ok(tone(1,1200)>500&&tone(.25,1200)<50&&tone(1.7,1200)<50,'Wrong independent audio offset');
  // A speed change moves the note boundary to 2 + 2/1.5 seconds, preserving pitch.
  for(const [hz,solo,mid,side,other] of [[400,2.75,2.25,3.15,800],[800,4,4.5,3.55,400]]){
    const level=tone(solo,hz);
    assert.ok(level>500&&tone(side,hz)>.7*level&&tone(side,other)<.1*level,'Missing retimed '+hz+' Hz tone');
    assert.ok(Math.abs(tone(mid,hz)/level-.5)<.12,'Wrong dissolve gain at '+mid);
  }
}

async function verifyMovie(page){
  await page.click('#timeline [data-action=export]');
  const download=page.locator('.tl-download');
  await download.waitFor({timeout:60000});
  const result=await page.request.get(await download.getAttribute('href'));
  assert.ok(result.ok());
  const movie=await result.body(),stride=192*108*3;
  const pixels=ffmpeg(['-i','pipe:0','-an','-vf','scale=192:108','-pix_fmt','rgb24','-f','rawvideo','pipe:1'],movie);
  assert.equal(pixels.length,126*stride);
  // The 12-frame lead is followed by 114 new frames. The two subtitle
  // starts round *up* to indices 54 and 108, in the middle of each fade.
  for(let i=0;i<126;i++){
    const frame=pixels.subarray(i*stride,(i+1)*stride);
    const enter=Math.min(1,Math.max(0,(i-48)/12)),exit=Math.min(1,Math.max(0,(i-102)/12));
    const target=[i<12?0:i<80?1-enter:1-exit,0,enter*(1-exit)].map(v=>255*v);
    const p=(54*192+96)*3,rgb=[...frame.subarray(p,p+3)];
    assert.ok(rgb.every((v,k)=>Math.abs(v-target[k])<=20),'Wrong RGB at frame '+i+': '+rgb);
    // All four backgrounds have zero green. Only the white captions add it.
    let ink=0;
    for(let j=84*192*3+1;j<stride;j+=3)if(frame[j]>100)ink++;
    const visible=[[3,9],[15,18],[24,36],[54,81],[108,126]].some(([a,b])=>i>=a&&i<b);
    assert.ok(visible?ink>10:ink===0,'Caption mismatch at frame '+i);
  }
  checkAudio(movie);
}

(async()=>{
  const baseURL=process.env.YUKII_URL?.replace(/\/$/,'');
  assert.ok(/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(baseURL)&&new URL(baseURL).port!=='7821',
    'Use an isolated local editor');
  const browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-gpu']});
  try{
    const page=await browser.newPage({baseURL,viewport:{width:1660,height:1000},serviceWorkers:'block'});
    page.setDefaultTimeout(12000);
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    const {id,before}=await fixture(page);
    async function read(){
      const response=await page.request.get('/api/projects/'+id);
      assert.ok(response.ok());
      return (await response.json()).document.timeline;
    }
    async function save(){
      await page.click('#saved');
      await page.waitForFunction(()=>document.querySelector('#saved').textContent==='本机已保存');
      return read();
    }
    const dialog=page.locator('#roughcut[open]'),ui=key=>dialog.locator('.rc-'+key);
    const rows=dialog.locator('.rc-item:not([data-kind=audio])');
    await dialog.waitFor();
    assert.ok(!await ui('motion-fit').isChecked());
    await ui('motion-fit').check();
    assert.ok(!await ui('cue-fit').isChecked());
    assert.equal(await ui('motion-first').inputValue(),'0');
    await ui('motion-first').selectOption({value:'1'});
    // The final 0.75 seconds cannot accommodate all 4.125 seconds of video.
    await ui('error').filter({hasText:/0\.25.*4/}).waitFor();
    assert.ok(await ui('submit').isDisabled());
    assert.equal(await page.locator('.tl-visual .tl-clip').count(),1);
    await ui('sort').click();
    assert.equal(await ui('motion-first').inputValue(),'1');
    assert.match(await ui('motion-range').textContent(),/2.*4/);
    assert.deepEqual(await rows.locator('.rc-cue-text').allTextContents(),cues.slice(1).map(c=>c[2]));
    assert.match(await ui('speed').textContent(),/1\.83/);
    for(const [i,frame] of [[1,55],[2,109]]){
      assert.ok((await rows.nth(i).locator('.rc-cut').textContent()).includes('切点第 '+frame+' 帧'));
    }
    assert.ok(await ui('submit').isEnabled());
    await ui('transition').selectOption('dissolve');
    await ui('seconds').fill('0.5');
    assert.match(await ui('speed').textContent(),/1\.5/);
    assert.match(await ui('summary').textContent(),/4\.75/);
    for(const [i,frame] of [[1,55],[2,109]]){
      const cut=await rows.nth(i).locator('.rc-cut').textContent();
      assert.ok(cut.includes('中点')&&cut.includes(String(frame)),cut);
    }
    const clock=page.locator('#timeline .tl-counter'),originalClock=await clock.textContent();
    const player=page.locator('#retimePlayer[open]');
    await ui('motion-preview').click();
    await player.locator('.rp-jump').selectOption({value:'54'});
    assert.equal(await player.locator('.rp-index').textContent(),'55 / 126 帧');
    assert.match(await player.locator('.rp-label').textContent(),/海湾/);
    assert.ok(await player.locator('.tl-caption-overlay').isVisible());
    assert.deepEqual(await read(),before);
    await player.locator('.rp-close').click();
    await player.waitFor({state:'hidden'});
    assert.equal(await clock.textContent(),originalClock);
    assert.ok(await ui('motion-fit').isChecked());
    assert.equal(await ui('motion-first').inputValue(),'1');
    assert.equal(await ui('transition').inputValue(),'dissolve');
    assert.deepEqual(await read(),before);
    await ui('submit').click();
    await dialog.waitFor({state:'hidden'});
    const after=await save();
    assert.deepEqual(after.clips[0],before.clips[0]);
    assert.deepEqual(after.captions[0],before.captions[0]);
    assert.deepEqual(after.captions.slice(1).map(c=>[c.start,c.end,c.text]),
      cues.map(([a,b,text])=>[(a+500)/1000,(b+500)/1000,text]));
    const added=after.clips.slice(1);
    assert.deepEqual(added.map(c=>[c.name,c.duration]),[['shot1.png',2],['shot2.mp4',2.75],['shot3.png',1]]);
    assert.ok(!added[0].transition);
    for(const clip of added.slice(1))assert.deepEqual(clip.transition,{type:'dissolve',duration:.5});
    const video=added[1];
    assert.deepEqual([video.start,video.sourceDuration,video.speed],[0,4.125,1.5]);
    assert.equal(video.duration*video.speed,video.sourceDuration);
    assert.deepEqual(after.audio.map(c=>[c.name,c.at,c.duration]),[['tone.wav',.5,.875]]);
    await page.click('#undo');
    assert.deepEqual(await save(),before);
    await page.click('#redo');
    assert.deepEqual(await save(),after);
    await page.reload({waitUntil:'networkidle'});
    assert.deepEqual(await save(),after);
    if(await page.isHidden('#timeline'))await page.click('#cut');
    await verifyMovie(page);
    assert.deepEqual(errors,[]);
    console.log('PASS mixed cue fit, source speed, offset audio, cue range, order, fades and 126 decoded frames');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
