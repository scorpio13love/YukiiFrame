/** Real canvas edits, local folding state, media shortcuts and command search. */
const assert=require('node:assert/strict');
const {chromium}=require('playwright');

(async()=>{
  const baseURL=process.env.YUKII_URL;
  assert.ok(baseURL&&new URL(baseURL).port!=='7821');
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
    const page=await browser.newPage({baseURL,viewport:{width:1440,height:900}});
    const errors=[];
    page.setDefaultTimeout(5000);
    page.on('pageerror',e=>errors.push(e.message));
    await page.goto('/',{waitUntil:'networkidle'});
    await page.click('#projects');
    await page.getByRole('button',{name:'文生图模板',exact:true}).click();
    await page.waitForSelector('#panel',{state:'hidden'});
    await page.click('#fit');
    const commands=page.locator('#canvasCommands');
    const run=async text=>{
      await page.keyboard.press('Control+k');
      await commands.locator('input').fill(text);
      await page.keyboard.press('Enter');
      await commands.waitFor({state:'hidden'});
    };
    await page.fill('.node.text textarea','雨后暮色，灯塔亮起');
    await run('灯塔亮起');
    assert.equal(await page.locator('.node.selected.text').count(),1);
    await run('折叠选中');
    assert.equal(await page.locator('.node.text textarea').isVisible(),false);
    await page.click('#saved');
    await page.waitForFunction(()=>document.querySelector('#saved').textContent==='本机已保存');
    await page.reload({waitUntil:'networkidle'});
    await page.waitForSelector('.node.text.is-folded');
    await page.click('.node.text .card-fold');
    assert.equal(await page.inputValue('.node.text textarea'),'雨后暮色，灯塔亮起');
    await page.click('#create');
    await page.keyboard.press('ArrowDown');
    assert.equal(await page.locator('#menu button:focus').count(),1);
    await page.keyboard.press('Escape');
    await run('txt2vid');
    await page.waitForSelector('.node.gen.is-h3');
    assert.equal(await page.locator('.node').count(),5);
    await page.click('#undo');
    assert.equal(await page.locator('.node').count(),3);
    await page.setInputFiles('#file',{name:'test.png',mimeType:'image/png',buffer:Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64')});
    await page.waitForSelector('.reference');
    await page.click('#fit');
    await page.hover('.reference img');
    await page.locator('.reference .media-quick [title="放大预览"]').click();
    await page.waitForSelector('#light[open]');
    await page.keyboard.press('Escape');
    await page.hover('.reference img');
    await page.locator('.reference .media-quick [title="添加到时间线"]').click();
    await page.waitForFunction(()=>document.querySelector('#clipCount').textContent==='1');
    for(const width of [1440,1160,960,768,390]){
      await page.setViewportSize({width,height:760});
      const right=await page.locator('#cut').evaluate(e=>e.getBoundingClientRect().right);
      assert.ok(right<=width+1,JSON.stringify({width,right}));
      await page.keyboard.press('Control+k');
      const bounds=await commands.boundingBox();
      assert.ok(bounds&&bounds.x>=0&&bounds.x+bounds.width<=width);
      const rows=commands.locator('.cc-list button');
      assert.ok((await rows.nth(1).boundingBox()).y>(await rows.first().boundingBox()).y);
      await page.keyboard.press('Escape');
    }
    assert.deepEqual(errors,[]);
    console.log('PASS command search, folding across reload, keyboard, H3 pair undo, image actions and responsive layout');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
