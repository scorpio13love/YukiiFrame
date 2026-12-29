/** Real subtitle timing, still-image synchronization and H.264 frame boundaries. */
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {chromium}=require('playwright');

const colors=[[255,0,0],[0,0,255],[255,0,255],[0,0,0]];
async function fixture(page){
  const {createDocument,addNode,uid}=await import('../web/graph.js');
  async function post(route,data,headers){
    const response=await page.request.post('/api/'+route,{data,headers});
    assert.ok(response.ok(),await response.text());
    return response.json();
  }
  const doc=createDocument(true);
  const stills=await page.evaluate(colors=>colors.map(rgb=>{
    const canvas=document.createElement('canvas');
    canvas.width=320;canvas.height=180;
    const ctx=canvas.getContext('2d');
    ctx.fillStyle='rgb('+rgb.join(',')+')';
    ctx.fillRect(0,0,320,180);
    return canvas.toDataURL().split(',')[1];
  }),colors);
  const clips=[];
  for(const [i,data] of stills.entries()){
    const asset=await post('assets',Buffer.from(data,'base64'),{'Content-Type':'image/png','X-File-Name':'frame'+i+'.png'});
    doc.assets.push(asset);
    const node=addNode(doc,'asset',i*340,0,{asset});
    clips.push({id:uid(),kind:'image',url:asset.url,name:asset.name,assetId:asset.id,originNodeId:node.id,
      start:0,duration:1,fit:'cover'});
  }
  clips[1].camera=[{t:0,x:0,y:.5,zoom:1.1},{t:1,x:1,y:.5,zoom:1.3}];
  const caption=(start,end,text,position='bottom',style='plain')=>({id:uid(),start,end,text,position,style});
  doc.timeline={width:1280,height:720,fps:24,clips,audio:[],workArea:{first:8,end:96},captions:[
    caption(.125,.625,'出发 Start'),caption(1,1.5,'蓝海 Ocean','bottom','box'),
    caption(2,2.5,'暮色 Dusk','top'),caption(3,3.75,'入夜 Night','bottom','gold')
  ]};
  return (await post('projects',{title:'Subtitle retiming',document:doc})).id;
}

async function verifyRender(page){
  await page.click('#timeline [data-action=export]');
  const download=page.locator('.tl-download');
  await download.waitFor({timeout:45000});
  const response=await page.request.get(await download.getAttribute('href'));
  assert.ok(response.ok());
  const raw=execFileSync(process.env.YUKII_FFMPEG,['-nostdin','-v','error','-i','pipe:0','-an',
    '-vf','scale=192:108','-pix_fmt','rgb24','-f','rawvideo','pipe:1'],
    {input:await response.body(),windowsHide:true,timeout:30000,maxBuffer:8*1024*1024});
  const stride=192*108*3;
  assert.equal(raw.length,85*stride);
  // No green in the stills. Count the white or gold ink in the two
  // caption strips independently of the center pixel and installed font.
  for(let n=0;n<85;n++){
    const frame=raw.subarray(n*stride,(n+1)*stride);
    const rgb=colors[[24,49,71,85].findIndex(end=>n<end)];
    assert.ok(rgb.every((c,i)=>Math.abs(frame[(54*192+96)*3+i]-c)<25),'Wrong image at frame '+n);
    function strip(y,visible){
      let ink=0;
      for(let p=y*192*3+1;p<(y+24)*192*3;p+=3)if(frame[p]>95)ink++;
      assert.ok(visible?ink>10:ink===0,'Caption mismatch at frame '+n+', row '+y+', ink '+ink);
    }
    strip(0,n>=51&&n<60);
    strip(84,(n>=3&&n<15)||(n>=27&&n<38)||n>=71);
  }
}

(async()=>{
  const baseURL=process.env.YUKII_URL;
  assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(baseURL)&&new URL(baseURL).port!=='7821',
    'Use the isolated server from tools/test_browser.py');
  const browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-gpu']});
  try{
    const page=await browser.newPage({baseURL,viewport:{width:1660,height:1020},serviceWorkers:'block'});
    page.setDefaultTimeout(10000);
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    const id=await fixture(page);
    await page.goto('/?project='+id+'&timeline=1',{waitUntil:'networkidle'});
    const dialog=page.locator('#retime[open]'),ui=name=>dialog.locator('.rt-'+name);
    const action=name=>page.locator('#timeline [data-action="'+name+'"]').click();
    const times=seq=>seq.captions.map(c=>[c.start,c.end]);
    async function save(){
      await page.click('#saved');
      await page.waitForFunction(()=>document.getElementById('saved').textContent==='本机已保存');
      const response=await page.request.get('/api/projects/'+id);
      assert.ok(response.ok());
      return (await response.json()).document.timeline;
    }
    async function open(){
      await action('retime');
      await dialog.waitFor();
    }
    async function range(first,last){
      await ui('first').selectOption(String(first));
      await ui('last').selectOption(String(last));
    }
    async function input(key,value){
      await ui(key).fill(String(value));
      await ui(key).blur();
    }
    async function close(key){
      await ui(key).click();
      await dialog.waitFor({state:'hidden'});
    }
    async function sync(first,start,end){
      await open();
      await range(first,first+1);
      await input('start',start);
      await input('end',end);
      await ui('later').click();
      assert.equal(+await ui('start').inputValue(),start+100);
      assert.equal(+await ui('end').inputValue(),end+100,'Nudging must preserve a scaled interval');
      await ui('earlier').click();
      await ui('fit').check();
      await ui('clip').selectOption('3');
      assert.ok(await ui('apply').isDisabled());
      assert.match(await ui('error').textContent(),/数量不足/);
      await ui('clip').selectOption(String(first));
      assert.ok(await ui('apply').isEnabled(),await ui('error').textContent());
      assert.match(await ui('cut').last().textContent(),first===1?/第 50–72 帧/:/第 72–85 帧/);
      await close('apply');
      return save();
    }
    async function seek(index,frame,total){
      const overlay=page.locator('.tl-caption-overlay'),counter=page.locator('.tl-counter');
      await page.locator('.tl-captions .tl-caption').nth(index).click();
      assert.equal(await counter.textContent(),(frame+1)+' / '+total+' 帧');
      assert.ok(await overlay.isVisible());
      await action('prevFrame');
      assert.equal(await counter.textContent(),frame+' / '+total+' 帧');
      assert.ok(await overlay.isHidden());
      await action('nextFrame');
      assert.ok(await overlay.isVisible());
    }
    const before=await save();
    function verify(sequence,expected,cuts){
      assert.deepEqual(times(sequence),expected);
      assert.deepEqual(sequence.captions.map(({start,end,...c})=>c),before.captions.map(({start,end,...c})=>c));
      assert.deepEqual(sequence.clips.map(({duration,...clip})=>clip),before.clips.map(({duration,...clip})=>clip));
      let cursor=0;
      assert.deepEqual(sequence.clips.map(c=>Math.round((cursor+=c.duration)*sequence.fps)),cuts);
      assert.deepEqual(sequence.workArea,{first:8,end:cuts.at(-1)});
    }
    await open();
    assert.equal(await ui('first').inputValue(),'0');
    assert.equal(await ui('last').inputValue(),'3');
    assert.ok(!await ui('fit').isChecked());
    await range(1,2);
    await input('shift',-500);
    await ui('error').filter({hasText:'重叠'}).waitFor();
    assert.ok(await ui('apply').isDisabled());
    await input('shift',125);
    assert.ok(await ui('apply').isEnabled());
    await page.setViewportSize({width:360,height:700});
    assert.ok(await dialog.evaluate(root=>[root,...root.querySelectorAll('.rt-main,.rt-tools,.rt-footer')]
      .every(el=>el.scrollWidth<=el.clientWidth+1)));
    await close('cancel');
    await page.setViewportSize({width:1660,height:1020});
    assert.deepEqual(await save(),before);
    assert.ok(await page.locator('#undo').isDisabled());

    await open();
    await input('shift',100);
    await close('apply');
    const shifted=await save();
    assert.deepEqual(times(shifted),[[.225,.725],[1.1,1.6],[2.1,2.6],[3.1,3.85]]);
    assert.deepEqual(shifted.clips,before.clips);
    await page.click('#undo');
    assert.deepEqual(await save(),before);

    // Scale only the two central captions by .91. The first image in
    // this range still begins at frame 24 and the next shot stays at 72.
    const middle=await sync(1,1100,2465);
    verify(middle,[[.125,.625],[1.1,1.555],[2.01,2.465],[3,3.75]],[24,49,72,96]);
    assert.deepEqual(middle.clips[3],before.clips[3]);
    await seek(2,49,96);
    await open();
    await ui('active').click();
    assert.equal(await ui('row').count(),1);
    assert.equal(await ui('row').getAttribute('data-index'),'2');
    await ui('start-cursor').click();
    assert.equal(await ui('start').inputValue(),'2041','Rounding up would select frame 50 instead of 49');
    await ui('all').click();
    assert.equal(await ui('row').count(),4);
    await close('cancel');

    // A tail range can shorten the film. Its first image must retain
    // the earlier cut even though the subtitle now starts two frames later.
    const tail=await sync(2,2125,3517);
    verify(tail,[[.125,.625],[1.1,1.555],[2.125,2.489],[2.917,3.517]],[24,49,71,85]);
    assert.deepEqual(tail.clips.slice(0,2),middle.clips.slice(0,2));
    await page.click('#undo');
    assert.deepEqual(await save(),middle);
    await page.click('#redo');
    assert.deepEqual(await save(),tail);
    await page.reload({waitUntil:'networkidle'});
    if(await page.isHidden('#timeline'))await page.click('#cut');
    assert.deepEqual(await save(),tail);
    await seek(3,71,85);
    await verifyRender(page);
    // At 24 fps, 85 frames span 3541.66… ms. The current cue ends
    // at 3517 ms. Extending to 3541 still fits, 3542 needs frame 86.
    await open();
    await ui('active').click();
    await input('end',3542);
    assert.match(await ui('note').textContent(),/超出/);
    await ui('end-film').click();
    assert.equal(await ui('end').inputValue(),'3541');
    assert.doesNotMatch(await ui('note').textContent(),/超出/);
    await close('apply');
    assert.equal(await page.locator('.tl-captions .tl-beyond').count(),0);
    await page.fill('.tl-caption-end','3.542');
    await action('retime');
    assert.ok(await dialog.isHidden(),'A pending manual edit must not be lost');
    assert.equal(await page.inputValue('.tl-caption-end'),'3.542');
    await action('saveCaption');
    assert.equal(await page.locator('.tl-captions .tl-beyond').count(),1);
    await page.click('#undo');
    assert.equal(await page.locator('.tl-captions .tl-beyond').count(),0);
    await page.click('#undo');
    assert.deepEqual(await save(),tail);
    assert.deepEqual(errors,[]);
    console.log('PASS subtitle shift, range scaling, still sync, history and all 85 exported frames');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
