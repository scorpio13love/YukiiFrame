/** Exercise prompt controls and bounded steps on actual canvas templates. */
const assert=require('node:assert/strict');
const {chromium}=require('playwright');

(async()=>{
  const baseURL=process.env.YUKII_URL;
  assert.ok(baseURL,'Run with tools/test_browser.py and an isolated library');
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
    const page=await browser.newPage({baseURL,viewport:{width:1366,height:768}});
    page.setDefaultTimeout(5000);
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.goto('/',{waitUntil:'networkidle'});
    await page.click('#projects');
    await page.getByRole('button',{name:'文生图模板',exact:true}).click();
    await page.locator('#panel').waitFor({state:'hidden'});
    await page.click('#fit');
    const prompt=page.locator('.node.text textarea');
    const expand=page.locator('.prompt-expand');
    const counter=page.locator('[data-ui=count]');
    const initial=(await prompt.boundingBox()).height;
    await prompt.fill('海边的灯塔'.repeat(390));
    assert.equal(await counter.textContent(),'1950 / 2000');
    await expand.click();
    assert.equal(await expand.getAttribute('aria-expanded'),'true');
    assert.ok((await prompt.boundingBox()).height>initial);
    await expand.click();
    assert.equal((await prompt.boundingBox()).height,initial);
    assert.equal((await prompt.inputValue()).length,1950);
    const steps=page.getByRole('spinbutton',{name:'推理步数',exact:true});
    const minus=page.getByRole('button',{name:'减少推理步数'});
    const plus=page.getByRole('button',{name:'增加推理步数'});
    await steps.fill('2');
    await minus.click();
    assert.equal(await steps.inputValue(),'1');
    assert.ok(await minus.isDisabled());
    await steps.fill('49');
    await plus.click();
    assert.equal(await steps.inputValue(),'50');
    assert.ok(await plus.isDisabled());
    await steps.press('ArrowDown');
    assert.equal(await steps.inputValue(),'49');
    assert.ok(await plus.isEnabled());
    await minus.click();
    await page.click('#saved');
    await page.waitForFunction(()=>document.querySelector('#saved').textContent==='本机已保存');
    await page.reload({waitUntil:'networkidle'});
    assert.equal(await steps.inputValue(),'48');
    assert.equal((await prompt.inputValue()).length,1950);
    await page.click('#projects');
    await page.getByRole('button',{name:'短片模板',exact:true}).click();
    await page.locator('#panel').waitFor({state:'hidden'});
    assert.equal(await steps.count(),2);
    const video=page.locator('.node.gen.is-video');
    assert.ok(await video.evaluate(el=>el.offsetHeight<=565),'leave a gap between storyboard rows');
    assert.ok(await video.locator('.seed').getByText('随机种子',{exact:true}).isVisible());
    assert.doesNotMatch(await video.innerText(),/undefined/);
    await plus.last().click();
    assert.equal(await steps.last().inputValue(),'26');
    assert.equal(await steps.first().inputValue(),'4');
    assert.deepEqual(await page.locator('.node.gen .params').evaluateAll(rows=>
      rows.map(row=>row.scrollWidth>row.clientWidth)),[false,false]);
    assert.deepEqual(errors,[]);
    console.log('PASS prompt expansion, length, step bounds, persistence, image and video controls');
  }finally{await browser.close()}
})();
