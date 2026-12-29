/** Real subtitle editor, SRT file drops, project portability and burned H.264 frames. */
const assert=require('node:assert/strict');
const {readFile}=require('node:fs/promises');
const {execFileSync}=require('node:child_process');
const {chromium}=require('playwright');

function verifyMovie(bytes,expected){
  const width=320,height=180;
  const raw=execFileSync(process.env.YUKII_FFMPEG,[
    '-nostdin','-v','error','-i','pipe:0','-an','-vf','scale=320:180',
    '-pix_fmt','gray','-f','rawvideo','pipe:1'
  ],{input:bytes,maxBuffer:8*1024*1024,windowsHide:true,timeout:30000});
  assert.equal(raw.length,width*height*72,'Three seconds at 24 fps');
  for(let n=0;n<72;n++){
    const frame=raw.subarray(n*width*height,(n+1)*width*height);
    const row=expected(n);
    for(let i=0;i<3;i++){
      const strip=frame.subarray(i*width*60,(i+1)*width*60);
      const ink=strip.filter(v=>v>100).length;
      if(row===i)assert.ok(ink>35,'Missing caption at frame '+n+' row '+i);
      else assert.ok(ink<3,'Unexpected text at frame '+n+' row '+i);
    }
  }
}

(async()=>{
  const baseURL=process.env.YUKII_URL;
  assert.ok(baseURL&&new URL(baseURL).port!=='7821','Use the isolated runner');
  const browser=await chromium.launch({channel:'chrome',headless:true});
  const page=await browser.newPage({baseURL,viewport:{width:1560,height:970},acceptDownloads:true});
  page.setDefaultTimeout(10000);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',r=>{
    if(r.method()==='POST'&&new URL(r.url()).pathname.startsWith('/api/jobs'))errors.push('Unexpected generation');
  });
  const button=name=>page.locator('[data-action="'+name+'"]');
  const current=()=>new URL(page.url()).searchParams.get('project');
  const rows=page.locator('.tl-captions .tl-caption');
  const field=key=>page.locator('.tl-caption-'+key);
  async function save(){
    await page.click('#saved');
    await page.waitForFunction(()=>document.getElementById('saved').textContent==='本机已保存');
    const result=await page.request.get('/api/projects/'+current());
    assert.equal(result.status(),200);
    return result.json();
  }
  async function drop(target,...files){
    await page.locator(target).evaluate((el,list)=>{
      const dataTransfer=new DataTransfer();
      for(const [name,encoded] of list){
        const bytes=Uint8Array.from(atob(encoded),c=>c.charCodeAt(0));
        dataTransfer.items.add(new File([bytes],name));
      }
      for(const type of ['dragover','drop']){
        const event=new DragEvent(type,{dataTransfer,bubbles:true,cancelable:true,clientX:740,clientY:320});
        el.dispatchEvent(event);
        if(!event.defaultPrevented)throw Error('Desktop file drop navigates away from the editor');
      }
    },files.map(([name,bytes])=>[name,Buffer.from(bytes).toString('base64')]));
    assert.ok(await page.locator('#dropHint').isHidden());
  }
  async function edit(index,position,style){
    await rows.nth(index).click();
    await field('position').selectOption(position);
    await field('style').selectOption(style);
    await button('saveCaption').click();
    assert.ok(await field('overlay').isVisible());
    assert.equal(await field('overlay').evaluate(c=>c.style.top),
      {top:'0%',middle:'39%',bottom:'78%'}[position]);
  }
  try{
    await page.goto('/',{waitUntil:'networkidle'});
    await page.fill('#title','字幕成片回归');
    const black=await page.evaluate(()=>{
      const canvas=document.createElement('canvas');
      canvas.width=320;canvas.height=180;
      canvas.getContext('2d').fillRect(0,0,320,180);
      return canvas.toDataURL().split(',')[1];
    });
    await drop('#canvas',['black.png',Buffer.from(black,'base64')]);
    await page.click('.reference .toCut');
    await page.waitForSelector('.tl-visual .tl-clip');
    const source='\uFEFF1\r\n00:00:00,250 --> 00:00:00,750\r\n黎明\r\nDawn\r\n\r\n'+
      '2\r\n00:00:01,000 --> 00:00:01,750\r\n雪落松林\r\n';
    await drop('#timeline',['scene.SRT',source]);
    await rows.nth(1).waitFor();
    assert.equal(await field('text').inputValue(),'黎明\nDawn');
    await edit(0,'top','gold');
    await edit(1,'bottom','box');
    await button('addCaption').click();
    assert.equal(await field('start').inputValue(),'1.75');
    await field('text').fill('山间小屋 <3');
    await field('start').fill('1.5');
    await field('end').fill('2.75');
    await button('saveCaption').click();
    assert.equal(await rows.count(),2,'Overlapping edits must not change the track');
    await field('start').fill('1.75');
    await field('position').selectOption('middle');
    await page.locator('.tl-visual .tl-clip').click();
    await rows.first().click();
    await page.click('#undo');
    assert.equal(await field('text').inputValue(),'山间小屋 <3','An unfinished caption survives selection changes');
    await button('export').click();
    assert.match(await page.textContent('#notice'),/先保存/);
    await field('text').press('Control+Enter');
    await rows.nth(2).waitFor();
    assert.equal(await rows.nth(2).textContent(),'山间小屋 <3');
    await button('deleteCaption').click();
    assert.equal(await rows.count(),2);
    await page.locator('.tl-scroll').focus();
    await page.keyboard.press('Control+z');
    assert.equal(await rows.count(),3);
    await page.click('#redo');
    assert.equal(await rows.count(),2);
    await page.click('#undo');
    assert.equal(await rows.count(),3);
    await button('first').click();
    assert.ok(await field('overlay').isHidden());
    await page.locator('.tl-scroll').focus();
    for(let i=0;i<6;i++)await page.keyboard.press('ArrowRight');
    assert.ok(await field('overlay').isVisible());
    assert.equal(await field('overlay').evaluate(c=>c.style.top),'0%');
    await page.keyboard.press('Shift+ArrowRight');
    for(let i=0;i<2;i++)await page.keyboard.press('ArrowRight');
    assert.ok(await field('overlay').isHidden(),'End of cue must be exclusive');

    const [download]=await Promise.all([page.waitForEvent('download'),button('exportSrt').click()]);
    const srt=await readFile(await download.path(),'utf8');
    assert.match(srt,/00:00:01,750 --> 00:00:02,750\r?\n山间小屋 <3/);
    const before=await save();
    const track=before.document.timeline.captions;
    assert.deepEqual(track.map(c=>c.position),['top','bottom','middle']);
    await drop('#canvas',['bad.srt','not an SRT']);
    await page.locator('#notice').filter({hasText:/字幕|时间|SRT/}).waitFor();
    await drop('#canvas',['a.srt',source],['b.srt',source]);
    assert.match(await page.textContent('#notice'),/单独/);
    assert.deepEqual((await save()).document.timeline.captions,track);
    const submitted=page.waitForRequest(r=>r.url().endsWith('/api/exports')&&r.method()==='POST');
    await button('export').click();
    const payload=(await submitted).postDataJSON();
    assert.equal(payload.captionImages.length,3);
    await page.waitForSelector('.tl-download:visible',{timeout:40000});
    const movie=await page.request.get(await page.getAttribute('.tl-download','href'));
    assert.ok(movie.ok());
    verifyMovie(await movie.body(),n=>n>=6&&n<18?0:n>=24&&n<42?2:n>=42&&n<66?1:-1);
    const original=await save();
    assert.ok(!JSON.stringify(original).includes('captionImages'));
    assert.deepEqual(original.document.exports[0].sequence.captions,track);
    const zip=await page.request.get('/api/projects/'+original.id+'/bundle?version='+original.version);
    assert.ok(zip.ok());
    const copied=page.waitForResponse(r=>r.url().endsWith('/api/bundles'));
    await drop('#canvas',['cut.yukii.zip',await zip.body()]);
    const response=await copied;
    assert.equal(response.status(),201);
    const {id}=await response.json();
    await page.waitForFunction(id=>new URL(location.href).searchParams.get('project')===id,id);
    assert.notEqual(current(),original.id);
    const copy=await save();
    assert.deepEqual(copy.document.timeline.captions,track);
    assert.deepEqual(copy.document.exports[0].sequence.captions,track);
    await page.goto('/?project='+id+'&timeline=1',{waitUntil:'networkidle'});
    await rows.first().click();
    assert.equal(await field('text').inputValue(),'黎明\nDawn');
    await field('text').fill('天亮了');
    await field('text').press('Control+s');
    await page.waitForFunction(()=>!document.querySelector('.tl-caption-form.is-dirty')&&
      document.getElementById('saved').textContent==='本机已保存');
    const updated=await (await page.request.get('/api/projects/'+id)).json();
    assert.equal(updated.document.timeline.captions[0].text,'天亮了');
    assert.equal(updated.document.exports[0].sequence.captions[0].text,'黎明\nDawn');
    await drop('#timeline',['too-large.srt',Buffer.alloc(1024*1024+1)]);
    await page.locator('#notice').filter({hasText:'1 MiB'}).waitFor();
    assert.equal(await rows.count(),3);
    assert.ok(await field('overlay').isVisible());
    await button('toggleCaptions').click();
    assert.ok(await field('overlay').isHidden());
    await page.click('#undo');
    await rows.first().click();
    assert.ok(await field('overlay').isVisible());
    await page.click('#redo');
    await rows.first().click();
    assert.ok(await field('overlay').isHidden());
    assert.ok(await button('exportSrt').isEnabled());
    const clean=page.waitForRequest(r=>r.url().endsWith('/api/exports')&&r.method()==='POST');
    await button('export').click();
    const noText=(await clean).postDataJSON();
    assert.equal(noText.captionsHidden,true);
    assert.equal(noText.captions.length,3);
    assert.ok(!Object.hasOwn(noText,'captionImages'));
    await page.waitForSelector('.tl-download:visible',{timeout:40000});
    verifyMovie(await (await page.request.get(await page.getAttribute('.tl-download','href'))).body(),()=>-1);
    const savedClean=await save();
    assert.equal(savedClean.document.exports[0].sequence.captionsHidden,true);
    assert.deepEqual(savedClean.document.exports[1].sequence.captions,track);
    await button('toggleCaptions').click();
    assert.ok(await field('overlay').isVisible());
    await page.setViewportSize({width:375,height:815});
    assert.ok(await button('addCaption').isVisible());
    assert.ok(await field('text').isVisible());
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),375);
    assert.deepEqual(errors,[]);
    console.log('Caption editing, desktop drops, SRT, preview, 72 burned and 72 clean frames, portable history passed.');
  }catch(e){
    console.error('Notice',await page.textContent('#notice'),errors);
    throw e;
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
