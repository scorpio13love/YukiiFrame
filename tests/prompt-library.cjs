/** Isolated Chrome with real project storage and synthetic job receipts. */
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {chromium}=require('playwright');

(async()=>{
  const baseURL=process.env.YUKII_URL;
  assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(baseURL)&&new URL(baseURL).port!=='7821');
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
    const page=await browser.newPage({baseURL,viewport:{width:1366,height:900},serviceWorkers:'block'});
    page.setDefaultTimeout(6000);
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.route('**/api/models**',route=>route.fulfill({json:{gpu:{name:'Test'},models:[
      {id:'image',name:'Test SD',kind:'SD',ready:true,capability:'image'},
      {id:'h3',name:'Test FL2VA',kind:'H3-Video',ready:true,capability:'video',
        modes:['img2vid','txt2vid'],provider:'sd.cpp-h3-video'}
    ]}}));
    await page.route('**/api/jobs**',route=>{
      const request=route.request();
      if(request.method()==='POST')return route.fulfill({status:202,json:{
        id:randomUUID().replaceAll('-',''),status:'queued',progress:0
      }});
      if(request.url().endsWith('/jobs'))return route.fulfill({json:{jobs:[]}});
      return route.fulfill({json:{status:'cancelled',progress:0}});
    });
    await page.goto('/',{waitUntil:'networkidle'});
    async function project(name){
      await page.click('#projects');
      await page.getByRole('button',{name,exact:true}).click();
      await page.locator('#panel').waitFor({state:'hidden'});
    }
    await project('文生图模板');
    await page.click('#fit');
    const shelf=page.locator('#promptShelf'),editor=page.locator('.node.text textarea');
    const image=page.locator('.node.text .prompt-shelf');
    const close=async()=>{
      await shelf.locator('.ps-close').click();
      await shelf.waitFor({state:'detached'});
    };
    const draft='初雪，暖灯与杉树林',sent='云海与日出，远方的灯塔';
    await editor.fill(draft);
    await image.click();
    assert.equal(await shelf.locator('.ps-item').count(),0);
    await shelf.locator('.ps-save').click();
    await close();
    await editor.fill(sent);
    const run=page.locator('.node.gen [data-ui=run]');
    const submit=async button=>{
      await Promise.all([page.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith('/api/jobs')),
        button.click()]);
      await page.waitForFunction(()=>!document.querySelector('.node.gen [data-ui=run]').disabled);
    };
    await submit(run);
    await submit(run);
    await image.click();
    assert.equal(await shelf.locator('.ps-item').count(),1);
    assert.equal(await shelf.locator('.ps-text').innerText(),sent);
    await shelf.locator('.ps-stars').click();
    await shelf.locator('input[type=search]').fill('不存在');
    assert.equal(await shelf.locator('.ps-item').count(),0);
    await shelf.locator('input[type=search]').fill('暖灯');
    await shelf.locator('.ps-use').click();
    assert.equal(await editor.inputValue(),draft);
    assert.equal(await page.locator('.node.text [data-ui=count]').innerText(),draft.length+' / 2000');
    await page.click('#undo');
    assert.equal(await editor.inputValue(),sent);
    await project('空白项目');
    const pixels=await page.evaluate(()=>document.createElement('canvas').toDataURL().split(',')[1]);
    await page.setInputFiles('#file',{name:'cloud.png',mimeType:'image/png',buffer:Buffer.from(pixels,'base64')});
    await page.locator('.reference').getByRole('button',{name:'图生视频',exact:true}).click();
    const card=page.locator('.node.is-video');
    await card.locator('[data-ui=model]').selectOption('h3');
    const h3=card.locator('.prompt-shelf'),field=card.locator('[data-ui=prompt]');
    await field.fill('固定镜头');
    await h3.click();
    await shelf.locator('.ps-add').click();
    assert.equal(await field.inputValue(),'固定镜头\n'+sent);
    await submit(card.locator('[data-ui=run]'));
    await page.click('#saved');
    await page.waitForFunction(()=>document.getElementById('saved').textContent==='本机已保存');
    await page.reload({waitUntil:'networkidle'});
    await h3.click();
    assert.equal(await shelf.locator('.ps-item').count(),2);
    assert.equal(await shelf.locator('.ps-video').count(),1);
    await shelf.locator('input[type=checkbox]').uncheck();
    await close();
    await field.fill('不要保存这条提示词');
    await submit(card.locator('[data-ui=run]'));
    await h3.click();
    assert.equal(await shelf.locator('.ps-item').count(),2);
    await page.setViewportSize({width:360,height:540});
    assert.ok(await shelf.evaluate(d=>d.scrollWidth<=d.clientWidth&&d.scrollHeight<=d.clientHeight));
    await shelf.locator('.ps-reset').click();
    await shelf.locator('.ps-delete').click();
    assert.equal(await shelf.locator('.ps-item').count(),0);
    await shelf.locator('.ps-stars').click();
    assert.equal(await shelf.locator('.ps-item').count(),0);
    await close();
    assert.deepEqual(errors,[]);
    console.log('PASS local prompt history, favorites, search, undo, H3 reuse, opt-out, clear and narrow screens');
  }finally{await browser.close();}
})();
