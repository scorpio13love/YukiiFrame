/** Run only through the isolated browser harness. */
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
(async()=>{
  const baseURL=process.env.YUKII_URL;
  assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(baseURL)&&new URL(baseURL).port!=='7821');
  const browser=await chromium.launch({channel:'chrome',headless:true});
  const page=await browser.newPage({baseURL,viewport:{width:1260,height:830}});
  page.setDefaultTimeout(6000);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const G=await import('../web/graph.js');
  const project=async()=>{
    const r=await page.request.post('/api/projects',{data:{title:'Vault',document:G.createDocument(true)}});
    assert.ok(r.ok());
    const {id}=await r.json();
    await page.goto('/?project='+id,{waitUntil:'networkidle'});
  };
  const l=s=>page.locator(s);
  const open=async()=>{
    await page.click('#assets');
    await page.click('.lib-vault');
    await page.waitForSelector('#vault .vt-nav');
  };
  const capture=async name=>{
    if(process.env.YUKII_VAULT_CAPTURE)await page.screenshot({path:'.local/'+name+'.png'});
  };
  try{
    await project();
    const slug='test-'+Date.now();
    const files=(await page.evaluate(()=>['#8bb6ce','#8ab5ce','#984712'].map(color=>{
      const c=document.createElement('canvas'),ctx=c.getContext('2d');
      ctx.fillStyle=color;ctx.fillRect(0,0,300,150);
      ctx.fillStyle='#f6e2c1';ctx.beginPath();ctx.arc(187,51,24,0,Math.PI*2);ctx.fill();
      return c.toDataURL().split(',')[1];
    }))).map((v,i)=>({name:slug+i+'.png',mimeType:'image/png',buffer:Buffer.from(v,'base64')}));
    await open();
    await page.setInputFiles('#vault [type=file]',files);
    await page.waitForSelector('#vault .vt-line strong[title^="'+slug+'"]');
    await page.fill('#vault [type=search]',slug);
    assert.equal(await l('.vt-card').count(),3);
    await page.click('.vt-similar');
    await page.waitForFunction(()=>document.querySelector('.vt-similar').textContent==='退出相似图');
    assert.equal(await l('.vt-card').count(),2);
    await page.click('.vt-open');
    await l('.vt-zoom img').waitFor();
    await page.keyboard.press('Escape');
    await page.click('.vt-similar');
    await page.click('.vt-add');
    await page.fill('.vt-form input','镜头/海边');
    await page.click('.vt-save');
    await page.waitForSelector('.vt-nav[data-folder="镜头/海边"]');
    await page.click('.vt-nav[data-scope=all]');
    await page.fill('#vault [type=search]',slug);
    await page.click('.vt-select');
    await page.selectOption('.vt-move','镜头/海边');
    await page.waitForFunction(()=>document.querySelector('.vt-nav[data-folder="镜头"] small').textContent==='3');
    await page.click('.vt-nav[data-folder="镜头"]');
    await l('.vt-star').first().click();
    await page.waitForSelector('.vt-star[aria-pressed=true]');
    await capture('vault');
    await page.setViewportSize({width:390,height:780});
    await l('.vt-pick').first().click();
    await capture('vault-small');
    assert.ok(await l('#vault').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    const url=await l('.vt-card.picked').getAttribute('data-url');
    await page.click('.vt-trash');await page.click('.vt-save');
    await page.waitForFunction(()=>document.querySelectorAll('.vt-card').length===2);
    await page.click('.vt-nav[data-scope=bin]');
    const original=l('.vt-card[data-url="'+url+'"]');
    await original.locator('.vt-pick').click();
    await page.click('.vt-restore');await original.waitFor({state:'detached'});
    await page.click('.vt-nav[data-scope=star]');
    await original.locator('.vt-pick').click();
    await page.click('.vt-place');
    await page.setViewportSize({width:1260,height:830});
    await page.waitForSelector('.node.reference');
    await page.click('#saved');
    await page.waitForFunction(()=>document.getElementById('saved').textContent==='本机已保存');
    await project();await open();
    await page.click('.vt-nav[data-folder="镜头/海边"]');
    assert.equal(await l('.vt-card').count(),3);
    await original.locator('.vt-pick').click();
    assert.ok(await l('.vt-trash').isDisabled());
    await l('.vt-card:not(.picked) .vt-pick').first().click();
    await page.click('.vt-place');
    assert.equal(await l('.node.reference').count(),2);
    await page.click('#undo');
    assert.equal(await l('.node.reference').count(),0);
    assert.deepEqual(errors,[]);
    console.log('PASS global vault import, similarities, folders, star, responsive preview, recycle bin, cross-project protection and undo');
  }catch(e){await capture('vault-error');console.error(errors);throw e;}
  finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
