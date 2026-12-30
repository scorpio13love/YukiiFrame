/** Real pointer capture, collision preview, manual overlap, recovery and persistence. */
const assert=require('node:assert/strict');
const {chromium}=require('playwright');

(async()=>{
  const baseURL=process.env.YUKII_URL;
  assert.ok(baseURL&&new URL(baseURL).port!=='7821');
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
    const p=await browser.newPage({baseURL,viewport:{width:1440,height:900}});
    p.setDefaultTimeout(5000);
    const errors=[];
    p.on('pageerror',e=>errors.push(e.message));
    await p.goto('/',{waitUntil:'networkidle'});
    await p.click('#projects');
    await p.getByRole('button',{name:'文生图模板',exact:true}).click();
    await p.waitForSelector('#panel',{state:'hidden'});
    await p.click('#fit');
    const coords=()=>p.locator('.node').evaluateAll(els=>els.map(e=>({
      x:e.offsetLeft,y:e.offsetTop,w:e.offsetWidth,h:e.offsetHeight
    })));
    const overlap=(a,b)=>a.x<b.x+b.w&&a.x+a.w>b.x&&a.y<b.y+b.h&&a.y+a.h>b.y;
    const guide=p.locator('.clearance-guide');
    const orig=await coords();
    const begin=async()=>{
      const a=await p.locator('.text h2').boundingBox(),b=await p.locator('.gen h2').boundingBox();
      await p.mouse.move(a.x+23,a.y+20);
      await p.mouse.down();
      await p.mouse.move(b.x+25,b.y+23,{steps:10});
    };
    await begin();
    await guide.waitFor({state:'visible'});
    const slot=await guide.evaluate(el=>[el.offsetLeft,el.offsetTop]);
    await p.mouse.up();
    assert.equal(await guide.isVisible(),false);
    const moved=await coords();
    assert.deepEqual([moved[0].x,moved[0].y],slot);
    assert.deepEqual(moved.slice(1),orig.slice(1));
    assert.ok(!overlap(...moved));
    await p.click('#undo');
    assert.deepEqual(await coords(),orig);
    await begin();
    await p.keyboard.down('Alt');
    assert.ok(!await guide.isVisible());
    await p.mouse.up();
    await p.keyboard.up('Alt');
    const manual=await coords();
    assert.ok(overlap(...manual));
    await p.click('#create');
    await p.click('#menu .clear-overlaps');
    assert.ok(!overlap(...await coords()));
    await p.click('#undo');
    assert.deepEqual(await coords(),manual);
    await p.click('#undo');
    await p.click('#create');
    await p.click('#menu .toggle-avoid');
    await p.click('#saved');
    await p.waitForFunction(()=>document.getElementById('saved').textContent==='本机已保存');
    await p.reload({waitUntil:'networkidle'});
    await p.click('#fit');
    await begin();
    assert.equal(await guide.isVisible(),false);
    await p.mouse.up();
    assert.ok(overlap(...await coords()));
    await p.click('#undo');
    await p.click('#create');
    await p.locator('#menu').getByText('提示词',{exact:true}).click();
    const created=await coords();
    assert.equal(created.length,orig.length+1);
    assert.ok(created.slice(0,-1).every(card=>!overlap(card,created.at(-1))));
    assert.deepEqual(errors,[]);
    console.log('PASS drag preview, Alt, overlap recovery, undo, preferences and creation');
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
