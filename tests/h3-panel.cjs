/** Real local project storage, synthetic inventory, no model or GPU needed. */
const assert=require('node:assert/strict');
const {chromium}=require('playwright');

(async()=>{
  const baseURL=process.env.YUKII_URL;
  assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(baseURL)&&new URL(baseURL).port!=='7821');
  const browser=await chromium.launch({channel:'chrome',headless:true});
  const page=await browser.newPage({baseURL,viewport:{width:1380,height:960},serviceWorkers:'block'});
  page.setDefaultTimeout(9000);
  const errors=[];
  let turbo=true;
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',request=>{
    if(request.method()==='POST'&&new URL(request.url()).pathname.startsWith('/api/jobs'))
      errors.push('Unexpected inference request');
  });
  await page.route('**/api/models',route=>route.fulfill({json:{gpu:{name:'Test'},models:[
    {id:'fixture-svd',name:'SVD',kind:'SVD',capability:'video',ready:true},
    {id:'fixture-h3',name:'MiniMax H3 FL2VA',kind:'H3-Video',capability:'video',ready:true,
      turbo_available:turbo,provider:'sd.cpp-h3-video',modes:['img2vid']}
  ]}}));
  const card=page.locator('.node.gen.is-video');
  const ui=key=>card.locator('[data-ui="'+key+'"]');
  async function save(){
    await page.click('#saved');
    await page.waitForFunction(()=>document.getElementById('saved').textContent==='本机已保存');
    const res=await page.request.get('/api/projects/'+new URL(page.url()).searchParams.get('project'));
    assert.equal(res.status(),200);
    return (await res.json()).document.nodes.find(n=>n.type==='gen'&&n.video);
  }
  try{
    await page.goto('/',{waitUntil:'networkidle'});
    await page.click('#projects');
    await page.getByRole('button',{name:'空白项目',exact:true}).click();
    await page.waitForSelector('#empty:visible');
    const image=await page.evaluate(()=>{
      const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');
      ctx.fillStyle='#6e9fbf';ctx.fillRect(0,0,300,150);
      return canvas.toDataURL().split(',')[1];
    });
    await page.setInputFiles('#file',{name:'sea.png',mimeType:'image/png',buffer:Buffer.from(image,'base64')});
    await page.locator('.reference').getByRole('button',{name:'图生视频',exact:true}).click();
    await ui('segments').selectOption('3');
    await ui('image_fit').selectOption('contain');
    await ui('video_size').selectOption('768x768');
    await ui('model').selectOption('fixture-h3');
    assert.equal(await ui('video_size').inputValue(),'384x384');
    assert.equal(await ui('frames').inputValue(),'22');
    assert.equal(await ui('steps').inputValue(),'8');
    assert.ok(await ui('steps').isDisabled()&&await ui('turbo').isChecked());
    assert.equal(await card.locator('.run-motion,.svd-motion,[data-ui=segments],[data-ui=image_fit]').count(),0);
    await ui('turbo').uncheck();
    assert.equal(await ui('steps').inputValue(),'20');
    await ui('steps').fill('16');
    await ui('turbo').check();
    await ui('turbo').uncheck();
    assert.equal(await ui('steps').inputValue(),'16');
    await ui('turbo').check();
    await ui('video_size').selectOption('224x384');
    await ui('frames').selectOption('39');
    await ui('prompt').fill('');
    await ui('run').click();
    assert.match(await page.locator('#notice').innerText(),/请填写 H3/);
    await ui('prompt').fill('海浪拍打礁石，镜头缓慢推进。');
    const first=await save();
    assert.ok(first.h3&&first.turbo);
    assert.equal(first.frames,39);
    assert.equal(first.fps,24);
    assert.equal(first.steps,8);
    assert.equal(first.prompt,'海浪拍打礁石，镜头缓慢推进。');
    for(const key of ['segments','image_fit','motion_bucket_id','noise_aug_strength','image_crop'])
      assert.equal(first[key],undefined);
    await page.reload({waitUntil:'networkidle'});
    assert.equal(await ui('prompt').inputValue(),first.prompt);
    assert.ok(await card.locator('.pad').evaluate(el=>el.scrollWidth<=el.clientWidth));
    await ui('model').selectOption('fixture-svd');
    const svd=await save();
    assert.equal(svd.steps,25);
    assert.equal(svd.video_size,'576x1024');
    for(const key of ['h3','frames','turbo','prompt','fps'])assert.equal(svd[key],undefined);
    assert.ok(await card.locator('.run-motion').isVisible());
    await page.click('#undo');
    assert.ok(await ui('turbo').isChecked());
    await save();
    turbo=false;
    await page.reload({waitUntil:'networkidle'});
    await ui('run').click();
    assert.match(await page.locator('#notice').innerText(),/关闭 Turbo/);
    await ui('turbo').uncheck();
    assert.ok(await ui('turbo').isDisabled()&&await ui('steps').isEnabled());
    await page.route('**/api/inference',route=>route.fulfill({json:{
      gpu:{name:'Test',free_mb:6000,total_mb:12000},profile:'auto',idle_minutes:5,
      gpu_guard:true,queued:0,loaded_ids:[],active:{stage:'sampling',mode:'img2vid',
        step:3,steps:8,progress:.4,budget_gib:5}
    }}));
    await page.click('#gpu');
    await page.locator('.mm-chunk').waitFor();
    assert.match(await page.locator('.mm-chunk').innerText(),/H3 显存预算 5 GiB/);
    await page.locator('.mm-settings summary').click();
    for(const [name,cap] of [['auto',7],['lean',4],['balanced',6]]){
      await page.locator('.mm-profile').selectOption(name);
      assert.ok((await page.locator('.mm-limits').innerText()).includes(cap+' GiB'));
    }
    assert.ok(await page.locator('.mm-configure').isDisabled());
    assert.deepEqual(errors,[]);
    console.log('PASS H3 video panel, SVD switch, active controls, Turbo availability, save and undo');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
