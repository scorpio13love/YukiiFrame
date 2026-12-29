/** Delayed image selection and a real preview-to-H.264 crossfade. */
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {chromium}=require('playwright');

async function fixture(page){
  const {createDocument,addNode,connect}=await import('../web/graph.js');
  const doc=createDocument(true);
  for(const color of ['red','lime','blue']){
    const png=await page.evaluate(fill=>{
      const el=document.createElement('canvas');
      el.width=320;el.height=180;
      const ctx=el.getContext('2d');
      ctx.fillStyle=fill;
      ctx.fillRect(0,0,el.width,el.height);
      return el.toDataURL().split(',')[1];
    },color);
    const upload=await page.request.post('/api/assets',{data:Buffer.from(png,'base64'),
      headers:{'Content-Type':'image/png','X-File-Name':color+'.png'}});
    assert.ok(upload.ok(),await upload.text());
    doc.assets.push(await upload.json());
  }
  const [red,green,blue]=doc.assets;
  const versions=doc.assets.map((a,i)=>({...a,params:{seed:40+i,steps:4,width:320,height:180}}));
  const gen=addNode(doc,'gen',30,30,{video:false,steps:4,versions});
  const result=addNode(doc,'result',430,30,{pinned:red.id});
  connect(doc,gen,result);
  const clip={kind:'image',assetId:red.id,url:red.url,name:red.name,start:0,duration:1};
  doc.timeline={width:1280,height:720,fps:24,audio:[],clips:[
    {...clip,id:'head'},
    {...clip,id:'tail',originNodeId:result.id,transition:{type:'dissolve',duration:.5}},
  ]};
  const res=await page.request.post('/api/projects',{data:{document:doc,title:'Image takes'}});
  assert.ok(res.ok(),await res.text());
  return {id:(await res.json()).id,green,blue};
}

// Decode both the screenshot and every frame of the exported movie in RGB.
function colors(input){
  return execFileSync(process.env.YUKII_FFMPEG,['-nostdin','-v','error','-i','pipe:0','-an',
    '-vf','crop=32:32,scale=2:2','-pix_fmt','rgb24','-f','rawvideo','pipe:1'],
    {input,timeout:30000,windowsHide:true});
}
function check(pixels,index,target){
  const rgb=[...pixels.subarray(index*12,index*12+3)];
  assert.ok(rgb.length===3&&rgb.every((v,i)=>Math.abs(v-target[i])<9),
    'frame '+index+' expected '+target+' got '+rgb);
}

(async()=>{
  const baseURL=process.env.YUKII_URL;
  assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(baseURL)&&new URL(baseURL).port!=='7821',
    'Use the isolated YUKII_URL from tools/test_browser.py');
  const browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-gpu']});
  let release;
  const gate=new Promise(resolve=>{release=resolve});
  try{
    const page=await browser.newPage({baseURL,viewport:{width:1360,height:900},serviceWorkers:'block'});
    page.setDefaultTimeout(12000);
    const errors=[];
    page.on('pageerror',err=>errors.push(err.message));
    const {id,green,blue}=await fixture(page);
    await page.route('**'+green.url,async route=>{await gate;await route.continue()});
    await page.goto('/?project='+id+'&timeline=1',{waitUntil:'domcontentloaded'});
    await page.click('.tl-visual .tl-clip[data-id=tail]');
    await page.click('.tl-takes');
    assert.ok(await page.isDisabled('.tk-all'));
    const card=a=>page.locator('.tk-card[data-id="'+a.id+'"]');
    await card(green).click();
    await page.waitForSelector('.tk-note:text("正在检查素材")');
    assert.ok(await page.isDisabled('.tk-apply'));
    await card(blue).click();
    await page.waitForSelector('.tk-apply:enabled');
    release();
    await card(green).locator('img').evaluate(img=>img.decode());
    assert.equal(await card(blue).getAttribute('aria-pressed'),'true');
    await page.fill('.tk-seek','18');
    const frame=page.locator('.tk-mount .tl-frame');
    await frame.locator('.tl-picture:visible img:visible').evaluateAll(async imgs=>{
      if(imgs.length!==2)throw Error('Expected two images during dissolve');
      await Promise.all(imgs.map(img=>img.decode()));
    });
    const center=[128,0,128];
    check(colors(await frame.screenshot()),0,center);
    await page.click('.tk-apply');
    await page.click('#timeline [data-action=export]');
    await page.waitForSelector('.tl-download:visible',{timeout:60000});
    const movie=await page.request.get(await page.getAttribute('.tl-download','href'));
    assert.ok(movie.ok());
    const pixels=colors(await movie.body());
    assert.equal(pixels.length,36*12);
    check(pixels,0,[255,0,0]);
    check(pixels,18,center);
    check(pixels,30,[0,0,255]);
    assert.deepEqual(errors,[]);
    console.log('Image version race, preview and 36-frame crossfade verified');
  }finally{release();await browser.close()}
})().catch(err=>{console.error(err);process.exitCode=1});
