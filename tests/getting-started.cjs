/** Entry points in a fresh offline library, with no weights or device setup. */
const assert=require('node:assert/strict');
const {chromium}=require('playwright');

(async()=>{
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
    const page=await browser.newPage({baseURL:process.env.YUKII_URL,viewport:{width:1280,height:720}});
    const errors=[];
    page.on('pageerror',err=>errors.push(err.message));
    page.setDefaultTimeout(6000);
    await page.goto('/',{waitUntil:'networkidle'});
    async function opensPicker(selector){
      const [picker]=await Promise.all([page.waitForEvent('filechooser'),page.click(selector)]);
      assert.ok(picker.isMultiple());
      await picker.setFiles([]);
    }
    await page.click('.inspect-model');
    assert.equal(await page.innerText('#panel h2 strong'),'模型与设备');
    await page.click('#panel h2 button');
    await opensPicker('.local-import');
    await page.click('#projects');
    await page.locator('#panel').getByText('空白项目',{exact:true}).click();
    await page.waitForSelector('#empty');
    assert.ok(await page.locator('[data-start]').evaluateAll(buttons=>
      buttons.length===3&&buttons.every(b=>parseFloat(getComputedStyle(b).paddingLeft)>=12)));
    await opensPicker('[data-start="import"]');
    await page.click('[data-start="story"]');
    await page.waitForSelector('#storyboard[open]');
    await page.keyboard.press('Escape');
    await page.click('[data-start="create"]');
    await page.locator('#menu').getByText('提示词',{exact:true}).click();
    await page.waitForSelector('.node.text');
    assert.equal(await page.isVisible('#empty'),false);
    assert.deepEqual(errors,[]);
    console.log('PASS missing model actions, native picker, empty project, storyboard and first node');
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
