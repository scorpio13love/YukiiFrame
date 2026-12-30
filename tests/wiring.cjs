/** Verify feedback before drop and cancellation without altering connections. */
const assert=require('node:assert/strict');
const {chromium}=require('playwright');

(async()=>{
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
    const page=await browser.newPage({baseURL:process.env.YUKII_URL,viewport:{width:1440,height:900}});
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.setDefaultTimeout(5000);
    await page.goto('/',{waitUntil:'networkidle'});
    const hint=page.locator('.wire-hint');
    const center=async selector=>{
      const r=await page.locator(selector).last().boundingBox();
      return [r.x+r.width/2,r.y+r.height/2];
    };
    async function start(selector){
      await page.mouse.move(...await center(selector));
      await page.mouse.down();
    }
    async function hover(selector,pattern){
      await page.mouse.move(...await center(selector),{steps:6});
      assert.equal(await hint.isVisible(),true);
      assert.match(await hint.innerText(),pattern);
    }
    const text='.gen .in[data-port=text]',image='.gen .in[data-port=image]';
    await start('.result .out');
    await hover(image,/循环/);
    assert.equal(await page.locator(image+'.wire-invalid').count(),1);
    await page.mouse.up();
    assert.equal(await hint.isVisible(),false);
    await start('.text .out');
    await hover(image,/不匹配/);
    await hover(text,/已连接/);
    await page.mouse.up();
    await page.mouse.dblclick(230,155);
    await page.locator('#menu').getByText('提示词',{exact:true}).click();
    await page.click('#fit');
    await start('.text .out');
    await hover(text,/替换/);
    await page.keyboard.press('Escape');
    await page.mouse.up();
    assert.equal(await hint.isVisible(),false);
    assert.equal(await page.locator('.node .target,.node .wire-invalid').count(),0);
    await start(text);
    await hover('.text .out',/替换/);
    await page.mouse.up();
    await start('.text .out');
    await hover(text,/已连接/);
    await page.mouse.up();
    assert.deepEqual(errors,[]);
    console.log('PASS wire direction, invalid port, cycle, replacement, Escape and reverse connection');
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
