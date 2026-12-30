/** Exercise canvas viewport and toolbar hit targets on short laptop displays. */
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
    const view=()=>page.locator('#world').evaluate(el=>el.style.transform);
    const zoom=async()=>parseInt(await page.textContent('#zoom'),10);
    async function toggle(open){
      await page.click('#cut');
      await page.locator('#timeline').waitFor({state:open?'visible':'hidden'});
      await page.waitForFunction(()=>parseFloat(getComputedStyle(document.documentElement)
        .getPropertyValue('--cut-height'))===document.querySelector('#timeline').offsetHeight);
    }
    await page.goto('/',{waitUntil:'networkidle'});
    await page.click('#projects');
    await page.getByRole('button',{name:'文生图模板',exact:true}).click();
    await page.locator('#panel').waitFor({state:'hidden'});
    await page.click('#fit');
    const start=await view(),initialZoom=await zoom();
    await toggle(true);
    assert.ok(await zoom()<initialZoom,'opening the timeline should fit the clipped graph');
    await page.locator('.text textarea').first().fill('A night sky');
    await page.click('#saved');
    await page.waitForFunction(()=>document.querySelector('#saved').textContent==='本机已保存');
    const id=await page.evaluate(()=>JSON.parse(localStorage.getItem('yukiiframe.current.v2')));
    const {document:project}=await (await page.request.get('/api/projects/'+id)).json();
    assert.equal(Math.round(project.view.k*100),initialZoom,'edits must not persist temporary zoom');
    await toggle(false);
    if(await view()!==start)errors.push('closing the timeline lost the original viewport');
    await page.click('#fit');
    await toggle(true);
    await page.click('#plus');
    const manual=await view();
    await toggle(false);
    assert.equal(await view(),manual,'preserve manual zoom');
    await page.click('#fit');
    await toggle(true);
    const before=await view();
    await page.mouse.move(200,160);
    await page.mouse.down({button:'middle'});
    await page.mouse.move(246,181,{steps:5});
    await page.mouse.up({button:'middle'});
    const panned=await view();
    assert.notEqual(panned,before);
    await toggle(false);
    assert.equal(await view(),panned,'preserve manual pan');
    await page.mouse.move(200,160);
    await page.mouse.wheel(0,2500);
    await page.waitForFunction(()=>parseInt(document.querySelector('#zoom').textContent,10)<=10);
    const grid=await page.locator('#canvas').evaluate(el=>parseFloat(el.style.backgroundSize));
    assert.ok(grid>=14,'zooming out should thin the dot grid');
    await page.click('#fit');
    await page.locator('.gen h2').first().click();
    await page.keyboard.press('Control+d');
    assert.equal(await page.locator('.gen').count(),2);
    await toggle(true);
    for(const [width,height] of [[1366,768],[1280,720],[1440,900]]){
      await page.setViewportSize({width,height});
      await page.waitForFunction(()=>{
        const nav=document.querySelector('body>nav');
        return nav.scrollHeight<=nav.clientHeight+1;
      });
      await page.locator('body>nav').hover();
      await page.mouse.wheel(0,900);
      await page.waitForFunction(()=>{
        const nav=document.querySelector('body>nav');
        return nav.scrollTop+nav.clientHeight>=nav.scrollHeight-1;
      });
      const hit=await page.locator('#redo').evaluate(button=>{
        const r=button.getBoundingClientRect();
        return document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.closest('button')?.id;
      });
      if(hit!=='redo'){
        errors.push(width+'px redo center hit '+hit);
        continue;
      }
      await page.click('#undo');
      assert.equal(await page.locator('.gen').count(),1);
      await page.click('#redo');
      assert.equal(await page.locator('.gen').count(),2);
    }
    assert.deepEqual(errors,[]);
    console.log('PASS timeline viewport restoration, manual zoom/pan, toolbar scrolling and undo/redo');
  }finally{await browser.close()}
})();
