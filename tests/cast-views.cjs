/** Reuse multi-view references across projects, including a simulated P-H3 submission. */
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
(async()=>{
  const baseURL=process.env.YUKII_URL;
  assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(baseURL)&&new URL(baseURL).port!=='7821');
  const browser=await chromium.launch({channel:'chrome',headless:true});
  const page=await browser.newPage({baseURL,viewport:{width:1300,height:850}});
  page.setDefaultTimeout(7000);
  const errors=[],posts=[];
  let multi=true;
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/api/models',r=>r.fulfill({json:{gpu:{name:'Test'},models:[
    {id:'base',kind:'SD',name:'Test',ready:true,capability:'image'},
    {id:'ph3',kind:'P-H3',name:'P-H3',ready:multi,capability:'image'}
  ]}}));
  await page.route('**/api/jobs',r=>{
    if(r.request().method()!=='POST')return r.continue();
    posts.push(r.request().postDataJSON());
    return r.fulfill({status:400,json:{error:'模拟任务'}});
  });
  async function blank(){
    const G=await import('../web/graph.js');
    const created=await page.request.post('/api/projects',{data:{title:'Views',document:G.createDocument(true)}});
    const {id}=await created.json();
    await page.goto('/?project='+id,{waitUntil:'networkidle'});
    return id;
  }
  async function open(){
    await page.click('#assets');
    await page.click('.lib-cast');
    await page.waitForSelector('#cast .cast-tools:visible');
  }
  async function snap(name){
    if(process.env.YUKII_CAST_CAPTURE)await page.screenshot({path:'.local/'+name+'.png'});
  }
  try{
    await blank();
    const files=(await page.evaluate(()=>['#86a5ce','#e9b768','#6db9b7','#c4aed8'].map((color,i)=>{
      const c=document.createElement('canvas'),ctx=c.getContext('2d');
      c.width=300;c.height=300;
      ctx.fillStyle=color;ctx.fillRect(0,0,300,300);
      ctx.fillStyle='#253048';ctx.beginPath();ctx.roundRect(60+i*7,70,180-i*14,168,55);ctx.fill();
      ctx.fillStyle='#fbf7ec';ctx.beginPath();ctx.roundRect(85+i*8,90,130-i*12,90,32);ctx.fill();
      ctx.fillStyle='#253048';ctx.beginPath();ctx.arc(123+i*5,135,10,0,Math.PI*2);ctx.fill();
      if(i!==1){ctx.beginPath();ctx.arc(178-i*3,135,10,0,Math.PI*2);ctx.fill();}
      return c.toDataURL().split(',')[1];
    }))).map((s,i)=>({name:'sample-'+i+'.png',mimeType:'image/png',buffer:Buffer.from(s,'base64')}));
    await open();
    await page.click('.cast-add');
    await page.fill('#cast input[type=text]','小机器人');
    await page.fill('#cast textarea','圆润外壳，奶白面板和深蓝外框');
    const filesInput='#cast input[type=file]';
    await page.setInputFiles(filesInput,files.slice(0,3));
    await page.click('.cast-new-view');
    await page.setInputFiles(filesInput,files[0]);
    await page.click('.cast-save');
    await page.waitForFunction(()=>document.querySelector('#cast footer').textContent.includes('重复'));
    await page.setInputFiles(filesInput,files[3]);
    const slots=page.locator('.cast-slot');
    assert.equal(await slots.count(),4);
    await page.click('.cast-drop');
    assert.equal(await slots.count(),3);
    await page.click('.cast-new-view');
    await page.setInputFiles(filesInput,files[3]);
    await slots.nth(1).click();
    await page.selectOption('.cast-angle','quarter');
    await page.click('.cast-right');
    assert.match(await slots.nth(2).textContent(),/图 3.*斜侧/);
    await page.click('.cast-left');
    assert.match(await slots.nth(1).textContent(),/图 2.*斜侧/);
    await snap('views');
    await page.click('.cast-main');
    assert.match(await slots.first().textContent(),/主图.*斜侧/);
    await page.click('.cast-save');
    await page.waitForSelector('.cast-card');
    const row=(await (await page.request.get('/api/cast')).json()).items.find(t=>t.name==='小机器人');
    assert.equal(row.angle,'quarter');
    assert.deepEqual(row.views.map(v=>v.angle),['front','back','detail']);
    const urls=[row,...row.views].map(v=>'/api/assets/'+v.image);
    const id=await blank();
    await open();
    await page.fill('#cast input[type=search]','小机器人');
    await page.click('.cast-edit');
    assert.equal(await slots.count(),4);
    await page.setViewportSize({width:390,height:770});
    assert.ok(await page.locator('.cast-body').evaluate(e=>e.scrollWidth<=e.clientWidth+1));
    await snap('views-mobile');
    await page.click('.cast-back');
    await page.setViewportSize({width:1300,height:850});
    await page.click('.cast-put');
    assert.equal(await page.locator('.reference').count(),4);
    await page.click('#undo');
    assert.equal(await page.locator('.reference').count(),0);
    await open();
    await page.fill('#cast input[type=search]','小机器人');
    await page.click('.cast-use');
    await page.waitForSelector('.mr-open');
    assert.equal(posts.length,0);
    await page.click('#saved');
    await page.waitForFunction(()=>document.querySelector('#saved').textContent==='本机已保存');
    const doc=(await (await page.request.get('/api/projects/'+id)).json()).document;
    assert.deepEqual(doc.assets.map(a=>a.url),urls);
    assert.deepEqual(doc.nodes.find(n=>n.type==='gen').extra_images,urls.slice(1));
    assert.equal(doc.nodes.filter(n=>n.type==='asset').length,1);
    assert.equal(doc.nodes.find(n=>n.type==='gen').model,'ph3');
    await page.reload({waitUntil:'networkidle'});
    const submitted=page.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith('/api/jobs'));
    await page.click('.node.gen [data-ui=run]');
    await submitted;
    assert.equal(posts[0].image,urls[0]);
    assert.deepEqual(posts[0].extra_images,urls.slice(1));
    multi=false;
    await blank();await open();
    await page.fill('#cast input[type=search]','小机器人');
    assert.equal(await page.textContent('.cast-use'),'仅用主图');
    await page.click('.cast-use');
    await page.waitForSelector('.node.gen');
    assert.equal(await page.inputValue('.node.gen [data-ui=model]'),'base');
    assert.deepEqual(errors,[]);
    console.log('PASS multi-view slots, selection, hashes, mobile, reuse, P-H3 order and single-model fallback');
  }catch(e){
    await snap('views-failure');
    console.error(await page.locator('#cast footer').allTextContents(),errors);
    throw e;
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
