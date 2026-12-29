/** Real desktop intake plus browser drops into a temporary project. */
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {mkdtemp,readFile,writeFile,rm,rmdir}=require('node:fs/promises');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const {chromium}=require('playwright');
const {YUKII_URL:baseURL,YUKII_PYTHON:python,YUKII_FFMPEG:ffmpeg}=process.env;
const options={windowsHide:true,timeout:30000};

async function launch(){
  const dir=await mkdtemp(join(tmpdir(),'yukii-cue-fit-'));
  const files=['shot10.png','第一批.SRT','shot2.png','room.wav'].map(name=>join(dir,name));
  const [blue,subtitle,red,audio]=files;
  try{
    const media=(...args)=>execFileSync(ffmpeg,['-nostdin','-v','error','-f','lavfi','-i',...args],options);
    for(const [color,file] of [['red',red],['blue',blue]])
      media('color='+color+':s=320x180','-frames:v','1','-threads','1',file);
    media('anullsrc=r=24000:cl=mono','-t','1.5',audio);
    await writeFile(subtitle,'\uFEFF1\r\n00:00:00,250 --> 00:00:00,625\r\n晨光 Dawn\r\n\r\n'+
      '2\r\n00:00:01,010 --> 00:00:01,500\r\n海湾 Cove\r\n');
    // Keep the launcher lock in the fixture directory. Only opening the
    // window is substituted so that Chrome can visit the returned URL.
    const output=execFileSync(python,['-B','-X','utf8','-c',[
      'import sys, launch',
      'from pathlib import Path',
      'from unittest.mock import patch',
      'launch.BASE=Path(sys.argv[1]).parent',
      'launch.PORT='+new URL(baseURL).port,
      "launch.URL='"+baseURL+"/'",
      "with patch.object(launch, 'open_studio') as opener:",
      " if launch.main(['--browser', *sys.argv[1:]]) != 0: sys.exit(1)",
      ' print(opener.call_args.args[1])'
    ].join('\n'),...files],{...options,encoding:'utf8'});
    const url=new URL(output.trim().split('\n').at(-1));
    assert.equal(url.origin,baseURL);
    assert.equal(url.searchParams.get('roughcut'),'1');
    return {url,blue:await readFile(blue),red:await readFile(red)};
  }finally{
    for(const file of files)await rm(file,{force:true});
    await rm(join(dir,'.local','launch.lock'),{force:true});
    await rmdir(join(dir,'.local')).catch(e=>{if(e.code!=='ENOENT')throw e;});
    await rmdir(dir);
  }
}

async function drop(page,target,items,valid=true){
  await page.locator(target).evaluate((el,entries)=>{
    const dataTransfer=new DataTransfer();
    for(const [name,data] of entries){
      const bytes=Uint8Array.from(atob(data),c=>c.charCodeAt(0));
      dataTransfer.items.add(new File([bytes],name,{type:name.endsWith('.png')?'image/png':'application/x-subrip'}));
    }
    for(const type of ['dragover','drop']){
      const event=new DragEvent(type,{dataTransfer,bubbles:true,cancelable:true,clientX:680,clientY:280});
      el.dispatchEvent(event);
      if(!event.defaultPrevented)throw Error('Editor did not handle the file drop');
    }
  },items.map(([name,body])=>[name,Buffer.from(body).toString('base64')]));
  if(valid)await page.locator('#roughcut[open]').waitFor();
  else await page.locator('#notice').filter({hasText:'本批素材未导入'}).waitFor();
}

async function checkMovie(page){
  await page.click('#timeline [data-action=export]');
  const download=page.locator('.tl-download');
  await download.waitFor({timeout:45000});
  const response=await page.request.get(await download.getAttribute('href'));
  assert.ok(response.ok());
  const pixels=execFileSync(ffmpeg,['-nostdin','-v','error','-i','pipe:0','-an','-vf','scale=192:108',
    '-pix_fmt','rgb24','-f','rawvideo','pipe:1'],{...options,input:await response.body(),maxBuffer:6*1024*1024});
  const stride=192*108*3;
  assert.equal(pixels.length,66*stride);
  // The second cue starts at 1.010 s. At 24 fps index 24 is still red
  // with no caption, and index 25 is the first blue frame with its text.
  for(let n=0;n<66;n++){
    const frame=pixels.subarray(n*stride,(n+1)*stride);
    const red=n<25||(n>=36&&n<48);
    const center=(54*192+96)*3;
    assert.ok(frame[center+(red?0:2)]>220&&frame[center+(red?2:0)]<30,'Wrong image at frame '+n);
    const visible=[[6,15],[25,36],[39,45],[48,66]].some(([start,end])=>n>=start&&n<end);
    // Neither solid background contains green. White glyphs add it only
    // within the caption strip, independent of the installed typeface.
    let ink=0;
    for(let i=84*192*3+1;i<stride;i+=3)if(frame[i]>100)ink++;
    assert.ok(visible?ink>10:ink===0,'Unexpected caption pixels at frame '+n+': '+ink);
  }
}

(async()=>{
  assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(baseURL)&&new URL(baseURL).port!=='7821',
    'Use the isolated server from tools/test_browser.py');
  const {url,red,blue}=await launch(),id=url.searchParams.get('project');
  assert.match(id,/^[a-f0-9]{32}$/);
  const browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-gpu']});
  try{
    const page=await browser.newPage({baseURL,viewport:{width:1660,height:1000},serviceWorkers:'block'});
    page.setDefaultTimeout(10000);
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    const dialog=page.locator('#roughcut[open]'),ui=name=>dialog.locator('.rc-'+name);
    const fit=ui('cue-fit');
    async function read(){
      const response=await page.request.get('/api/projects/'+id);
      assert.ok(response.ok());
      return (await response.json()).document;
    }
    async function save(){
      await page.click('#saved');
      await page.waitForFunction(()=>document.getElementById('saved').textContent==='本机已保存');
      return (await read()).timeline;
    }
    async function close(action){
      await ui(action).click();
      await dialog.waitFor({state:'hidden'});
    }
    const values=track=>track.captions.map(cue=>[cue.start,cue.end,cue.text]);
    const source=await read(),original=source.timeline;
    assert.deepEqual(source.nodes.map(n=>n.asset.kind),['image','image','audio']);
    assert.deepEqual(original.clips,[]);
    assert.deepEqual(values(original),[[.25,.625,'晨光 Dawn'],[1.01,1.5,'海湾 Cove']]);
    await page.goto(url.href,{waitUntil:'networkidle'});
    await dialog.waitFor();
    assert.ok(!await fit.isChecked()&&await ui('remove-srt').isHidden());
    await ui('transition').selectOption('dissolve');
    await fit.check();
    assert.ok(await ui('duration').isDisabled()&&await ui('transition').isDisabled());
    await ui('sort').click();
    assert.deepEqual(await ui('cue-text').allTextContents(),['晨光 Dawn','海湾 Cove']);
    await close('submit');
    const first=await save();
    assert.deepEqual(first.clips.map(c=>c.originNodeId),[source.nodes[1].id,source.nodes[0].id]);
    assert.deepEqual(first.captions,original.captions);
    assert.ok(first.clips.every(c=>!c.transition));
    assert.equal(first.audio[0].at,0);
    assert.equal(first.audio[0].originNodeId,source.nodes[2].id);
    const second=Buffer.from('\uFEFF1\n00:00:00,125 --> 00:00:00,375\n归航 Home\n\n'+
      '2\n00:00:00,500 --> 00:00:01,250\n暮色 Dusk\n','utf16le');
    const batch=[['shore.png',red],['第二批.srt',second],['sky.png',blue]];
    await drop(page,'#canvas',batch);
    await fit.check();
    await ui('remove').first().click();
    assert.ok(await ui('submit').isDisabled());
    await close('cancel');
    assert.deepEqual(await save(),first);
    await drop(page,'#timeline',batch);
    assert.ok(await ui('remove-srt').isVisible()&&!await fit.isChecked());
    await fit.check();
    await close('submit');
    const combined=await save();
    assert.deepEqual(combined.clips.slice(0,2),first.clips);
    assert.deepEqual(combined.clips.slice(2).map(c=>c.url),first.clips.map(c=>c.url));
    assert.deepEqual(combined.captions.slice(0,2),first.captions);
    assert.deepEqual(values(combined).slice(2),[[1.625,1.875,'归航 Home'],[2,2.75,'暮色 Dusk']]);
    await page.click('#undo');
    assert.deepEqual(await save(),first,'One undo removes both the new captions and the new pictures');
    await page.click('#redo');
    assert.deepEqual(await save(),combined);
    await page.reload({waitUntil:'networkidle'});
    assert.ok(await dialog.isHidden());
    if(await page.isHidden('#timeline'))await page.click('#cut');
    assert.deepEqual(await save(),combined);
    await checkMovie(page);

    // An existing caption can reach past the last frame. Keep it intact
    // when a staged SRT overlaps it, including after dropping that SRT.
    await page.locator('.tl-captions .tl-caption').last().click();
    await page.fill('.tl-caption-end','3.25');
    await page.click('[data-action=saveCaption]');
    const extended=await save();
    assert.equal(extended.captions.at(-1).end,3.25);
    await drop(page,'#canvas',[['extra.png',red],['overlap.srt','1\n00:00:00,000 --> 00:00:00,500\n冲突']]);
    if(await ui('submit').isEnabled())await ui('submit').click();
    await ui('error').filter({hasText:'重叠'}).waitFor();
    assert.equal(await page.locator('.tl-visual .tl-clip').count(),4);
    await ui('remove-srt').click();
    await ui('duration').fill('0.5');
    await close('submit');
    const final=await save();
    assert.equal(final.clips.length,5);
    assert.deepEqual(final.captions,extended.captions);
    // The SRT is parsed before the first upload, even when it is the last file.
    let uploads=0;
    page.on('request',r=>{if(r.method()==='POST'&&r.url()===baseURL+'/api/assets')uploads++;});
    const before=(await read()).nodes;
    await drop(page,'#canvas',[['unused.png',red],['bad.srt','broken subtitle']],false);
    assert.ok(await dialog.isHidden());
    assert.equal(uploads,0);
    assert.deepEqual(await save(),final);
    assert.deepEqual((await read()).nodes,before);
    assert.deepEqual(errors,[]);
    console.log('PASS SRT launch and drops, sorted cue timing, undo, conflict handling and 66 rendered frames');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
