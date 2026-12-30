/** Runs against an isolated studio. Optional real LCM mode takes a local still. */
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const fs=require('node:fs/promises');
(async()=>{
  const baseURL=process.env.YUKII_URL;
  assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(baseURL)&&new URL(baseURL).port!=='7821');
  const real=process.argv[2];
  const browser=await chromium.launch({channel:'chrome',headless:true});
  const page=await browser.newPage({baseURL,viewport:{width:1410,height:935}});
  page.setDefaultTimeout(7500);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  if(!real){
    await page.route('**/api/models',r=>r.fulfill({json:{gpu:{name:'Test'},models:[
      {id:'base',name:'Local model',kind:'SD',ready:true}
    ]}}));
    await page.route('**/api/jobs',r=>r.request().method()==='POST'?
      r.fulfill({status:400,json:{error:'模拟回执'}}):r.continue());
  }
  const l=s=>page.locator(s);
  async function save(){
    await page.click('#saved');
    await page.waitForFunction(()=>document.getElementById('saved').textContent==='本机已保存');
    const id=new URL(page.url()).searchParams.get('project');
    return (await page.request.get('/api/projects/'+id)).json();
  }
  try{
    await page.goto('/',{waitUntil:'networkidle'});
    const png=await page.evaluate(()=>{
      const c=document.createElement('canvas'),ctx=c.getContext('2d');
      ctx.fillStyle='#12558a';ctx.fillRect(0,0,300,150);
      return c.toDataURL().split(',')[1];
    });
    await page.setInputFiles('#file',real||{name:'blue.png',mimeType:'image/png',buffer:Buffer.from(png,'base64')});
    const open=async()=>{
      await l('.reference').first().hover();
      await l('.reference [title="图片工坊"]').first().click();
      await l('#retouch').waitFor();
    };
    await open();
    if(real){
      const model=await l('.rt-model option').evaluateAll(opts=>opts.find(o=>o.textContent==='LCM_Dreamshaper_v7')?.value);
      assert.ok(model);
      await page.selectOption('.rt-model',model);
    }
    await page.selectOption('.rt-size','512x512');
    await page.fill('#retouch textarea','A lighthouse with a dark red tower, orange sunset, ocean waves, cinematic');
    const box=await l('.rt-stage canvas').boundingBox();
    const paint=async()=>{
      await page.mouse.move(box.x+box.width*.48,box.y+box.height*.19);
      await page.mouse.down();await page.mouse.move(box.x+box.width*.48,box.y+box.height*.52,{steps:18});
      await page.mouse.up();
    };
    await paint();await page.click('.rt-undo');
    await page.click('.rt-apply');
    assert.match(await l('#retouch small').innerText(),/画笔/);
    await paint();
    if(real)await page.screenshot({path:'paint.png'});
    await page.click('.rt-apply');
    await l('.rt-mask').waitFor();
    const project=await save(),gen=project.document.nodes.find(n=>n.edit_mask);
    assert.match(gen.edit_mask,/^\/api\/assets\/[0-9a-f]{64}$/);
    const zip=await page.request.get('/api/projects/'+project.id+'/bundle?version='+project.version);
    assert.equal(zip.status(),200);
    const restored=await page.request.post('/api/bundles',{data:await zip.body(),headers:{'Content-Type':'application/zip'}});
    assert.equal(restored.status(),201,await restored.text());
    assert.ok((await restored.json()).document.nodes.some(n=>n.edit_mask===gen.edit_mask));
    await page.reload({waitUntil:'networkidle'});
    const card=l('.node.gen').filter({has:l('.rt-mask')});
    const response=page.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname==='/api/jobs');
    await card.locator('[data-ui=run]').click();
    const receipt=await response,body=receipt.request().postDataJSON();
    assert.equal(body.edit_mask,gen.edit_mask);
    if(real){
      assert.equal(receipt.status(),202,await receipt.text());
      let job=await receipt.json();
      for(let i=0;i<240&&['running','queued'].includes(job.status);i++){
        await page.waitForTimeout(1000);
        job=await (await page.request.get('/api/jobs/'+job.id)).json();
      }
      assert.equal(job.status,'done',job.error);
      for(const [name,url] of [['source',body.image],['mask',body.edit_mask],['result',job.image_url]])
        await fs.writeFile(name+'.png',await (await page.request.get(url)).body());
      await page.waitForSelector('.node.result img[src="'+job.image_url+'"]');
      await page.click('#board');
      await page.click('.rb-pick');await page.click('.rb-append');
      await page.waitForFunction(()=>document.querySelector('#clipCount').textContent==='1');
      assert.equal((await save()).document.timeline.clips[0].url,job.image_url);
      // On the same real pipeline, vary one prompt slot on an extension mask.
      await page.click('#cut');
      await page.click('#fit');
      await open();
      await page.click('#retouch [data-mode="extend"]');
      await page.selectOption('.rt-size','768x512');
      await page.selectOption('.rt-model',body.model_id);
      await page.fill('#retouch textarea','Extend ocean waves');
      await page.screenshot({path:'extension.png'});
      await page.click('.rt-apply');
      await l('#retouch').waitFor({state:'hidden'});
      await l('.node.gen.selected .more').click();
      await page.click('#menu .mx-open');
      await page.fill('#mx-prompt','Ocean waves, rocky cliffs and a lighthouse at {{time}}');
      await page.fill('.mx-vars input','dawn | dusk');
      await page.fill('#mx-seed','2352');
      await page.click('.mx-apply');
      await page.click('.run-selection');
      await page.click('.rp-start');
      await page.waitForFunction(()=>document.querySelector('#board b').textContent==='3',null,{timeout:180000});
      await page.click('#board');
      await l('.rb-pick').nth(0).click();await l('.rb-pick').nth(1).click();
      await page.click('.rb-foot .rb-go');
      await l('.rb-col').first().locator('.rb-fav').click();
      await l('.rb-col').first().locator('.rb-star').last().click();
      await page.waitForFunction(()=>[...document.querySelectorAll('.rb-frame img')].every(el=>el.naturalWidth===768));
      await page.screenshot({path:'compare.png'});
      await page.click('.rb-close');
      const final=(await save()).document;
      const pair=final.nodes.filter(n=>n.type==='gen').slice(-2).map(n=>n.versions.at(-1));
      assert.ok(pair.every(t=>t.params.edit_mask&&t.params.seed===2352));
      assert.notEqual(pair[0].params.prompt,pair[1].params.prompt);
      assert.ok(pair.some(t=>final.assetInfo[t.url]?.favorite&&final.assetInfo[t.url]?.rating===5));
      console.log('PASS two real masked matrix branches, comparison and rating');
    }else{
      await card.locator('[data-ui=clearInput]').click();
      assert.equal(await l('.rt-mask').count(),0);
      await page.click('#undo');await l('.rt-mask').waitFor();
      await open();await page.click('[data-mode="extend"]');
      await page.fill('#retouch textarea','Extend coast');
      await page.click('.rt-apply');await l('#retouch').waitFor({state:'hidden'});
      assert.equal(await l('.rt-mask').count(),2);
      await open();await page.click('#retouch [data-mode="crop"]');
      await page.selectOption('.rt-size','double');
      await page.click('.rt-apply');await l('#retouch').waitFor({state:'hidden'});
      const src=(await save()).document.nodes.filter(n=>n.type==='asset').at(-1).asset.url;
      assert.deepEqual(await page.evaluate(async url=>{
        const img=new Image();img.src=url;await img.decode();return [img.width,img.height];
      },src),[600,300]);
    }
    assert.deepEqual(errors,[]);
    console.log('PASS mask brush, branch, reload, ZIP and '+(real?'real LCM timeline':'disconnect, undo, extend, resize'));
  }catch(e){
    if(real)await page.screenshot({path:'failure.png'});
    console.error(errors);throw e;
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
