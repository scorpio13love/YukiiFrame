/** Real canvas, local image uploads and persistence, stubbed model inventory and GPU. */
const assert=require('node:assert/strict');
const {chromium}=require('playwright');

(async()=>{
  const baseURL=process.env.YUKII_URL;
  assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(baseURL)&&new URL(baseURL).port!=='7821');
  const browser=await chromium.launch({channel:'chrome',headless:true});
  const page=await browser.newPage({baseURL,viewport:{width:1380,height:960},serviceWorkers:'block'});
  page.setDefaultTimeout(5500);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/api/models',route=>route.fulfill({json:{gpu:{name:'Test'},models:[
    {id:'ph3',name:'P-H3 Image',kind:'P-H3',ready:true},
    {id:'base',name:'SDXL',kind:'SDXL',ready:true}
  ]}}));
  await page.route('**/api/jobs',route=>route.request().method()==='POST'?
    route.fulfill({status:400,json:{error:'模拟回执'}}):route.continue());
  try{
    await page.goto('/',{waitUntil:'networkidle'});
    const files=(await page.evaluate(()=>['#456aaf','#f9bb65','#1a9591'].map(color=>{
      const c=document.createElement('canvas'),ctx=c.getContext('2d');
      ctx.fillStyle=color;ctx.fillRect(0,0,300,150);
      return c.toDataURL().split(',')[1];
    }))).map((b,i)=>({name:['blue','gold','green'][i]+'.png',mimeType:'image/png',buffer:Buffer.from(b,'base64')}));
    const card=page.locator('.node.gen').first(),dialog=page.locator('#multiRef');
    await page.setInputFiles('#file',files[0]);
    await page.locator('.reference .use').first().click();
    await card.locator('[data-ui=model]').selectOption('ph3');
    const open=()=>card.locator('.mr-open').click();
    const urls=()=>dialog.locator('.mr-extra img').evaluateAll(imgs=>imgs.map(i=>i.getAttribute('src')));
    await open();
    await dialog.locator('input[type=file]').setInputFiles(files);
    await dialog.locator('.mr-extra').nth(1).waitFor();
    const original=await urls();
    assert.equal(original.length,2);
    await dialog.locator('.mr-next').click();
    assert.deepEqual(await urls(),original.reverse());
    if(process.env.YUKII_CAPTURE)await page.screenshot({path:'.local/multi-ref.png'});
    await dialog.locator('.mr-apply').click();
    await page.click('#saved');
    await page.waitForFunction(()=>document.getElementById('saved').textContent==='本机已保存');
    await page.reload({waitUntil:'networkidle'});
    await open();
    assert.deepEqual(await urls(),original);
    await dialog.locator('.mr-remove').first().click();
    await dialog.locator('.mr-choice').first().click();
    assert.equal((await urls()).length,2);
    await dialog.locator('.mr-cancel').click();
    await page.fill('#prompt','Edit <Picture 1>. Use the colors from <Picture 2>.');
    const request=page.waitForRequest(req=>req.method()==='POST'&&req.url().endsWith('/api/jobs'));
    await card.locator('[data-ui=run]').click();
    assert.deepEqual((await request).postDataJSON().extra_images,original);
    await card.locator('[data-ui=model]').selectOption('base');
    await card.locator('.mr-open').waitFor({state:'hidden'});
    await card.locator('[data-ui=model]').selectOption('ph3');
    await open();
    assert.deepEqual(await urls(),[]);
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
