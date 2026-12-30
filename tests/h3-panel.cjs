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
  const submissions=[];
  await page.route('**/api/jobs**',route=>{
    const req=route.request();
    if(req.method()!=='POST')return route.continue();
    submissions.push({endpoint:new URL(req.url()).pathname,...req.postDataJSON()});
    return route.fulfill({status:400,json:{error:'模拟回执'}});
  });
  await page.route('**/api/models',route=>route.fulfill({json:{gpu:{name:'Test'},models:[
    {id:'fixture-svd',name:'SVD',kind:'SVD',capability:'video',ready:true},
    {id:'fixture-h3',name:'MiniMax H3 FL2VA',kind:'H3-Video',capability:'video',ready:true,
      turbo_available:turbo,provider:'sd.cpp-h3-video',modes:['img2vid','txt2vid']}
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
    assert.equal(await card.locator('.run-motion,.svd-motion,[data-ui=image_fit]').count(),0);
    assert.equal(await ui('segments').inputValue(),'1');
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
    await ui('video_size').selectOption('640x384');
    await ui('segments').selectOption('3');
    assert.match(await ui('duration').textContent(),/115 帧 · 4.79 秒/);
    await ui('crop').click();
    const editor=page.locator('#frameEditor[open]');
    await editor.locator('.fc-apply:enabled').waitFor();
    assert.equal(await editor.locator('.cam-format').count(),await ui('video_size').locator('option').count());
    await editor.locator('.cam-format[value="384x640"]').click();
    await editor.locator('.fc-zoom').evaluate(e=>{e.value=130;e.dispatchEvent(new Event('input'));});
    await editor.locator('.fc-apply').click();
    assert.equal(await ui('video_size').inputValue(),'384x640');
    await ui('end_file').setInputFiles({name:'end.png',mimeType:'image/png',buffer:Buffer.from(image,'base64')});
    await ui('end_preview').waitFor();
    await ui('end_crop').click();
    await editor.locator('.fc-apply:enabled').waitFor();
    assert.equal(await editor.locator('h2').textContent(),'尾帧取景');
    await editor.locator('.fc-zoom').evaluate(e=>{e.value=175;e.dispatchEvent(new Event('input'));});
    await editor.locator('.fc-x').evaluate(e=>{e.value=28;e.dispatchEvent(new Event('input'));});
    await editor.locator('.fc-y').evaluate(e=>{e.value=8;e.dispatchEvent(new Event('input'));});
    await editor.locator('.fc-apply').click();
    await ui('end_preview').click();
    assert.equal(await page.locator('#light[open] img').evaluate(e=>e.style.transform),'scale(1.75)');
    await page.locator('#light[open]').click();
    const custom=await save();
    assert.equal(custom.image_crop.zoom,1.3);
    assert.deepEqual(custom.end_image_crop,{x:.28,y:.08,zoom:1.75});
    assert.equal(custom.segments,3);
    assert.match(custom.end_image,/^\/api\/assets\/[a-f0-9]{64}$/);
    await ui('clear_end').click();
    const cleared=await save();
    assert.equal(cleared.end_image,undefined);
    assert.equal(cleared.end_image_crop,undefined);
    await ui('end_image').selectOption(custom.end_image);
    assert.equal((await save()).end_image_crop,undefined);
    await page.click('#undo');
    await page.click('#undo');
    assert.deepEqual((await save()).end_image_crop,custom.end_image_crop);
    await page.reload({waitUntil:'networkidle'});
    assert.equal(await ui('end_image').inputValue(),custom.end_image);
    await ui('end_crop').click();
    await editor.locator('.fc-apply:enabled').waitFor();
    assert.equal(await editor.locator('.fc-zoom').inputValue(),'175');
    await editor.getByRole('button',{name:'重置居中'}).click();
    await editor.locator('.fc-apply').click();
    const reset=await save();
    assert.equal(reset.end_image_crop,undefined);
    assert.deepEqual(reset.image_crop,custom.image_crop);
    assert.equal(reset.end_image,custom.end_image);
    await page.click('#undo');
    assert.equal(await ui('segments').inputValue(),'3');
    assert.ok(await card.locator('.pad').evaluate(el=>el.scrollWidth<=el.clientWidth));
    await ui('run').click();
    await page.locator('#notice').filter({hasText:'模拟回执'}).waitFor();
    assert.equal(submissions.length,1);
    assert.equal(submissions[0].endpoint,'/api/jobs');
    for(const key of ['segments','frames','image_crop','end_image','end_image_crop','video_size'])
      assert.deepEqual(submissions[0][key],custom[key]);
    await ui('model').selectOption('fixture-svd');
    const svd=await save();
    assert.equal(svd.steps,25);
    assert.equal(svd.video_size,'576x1024');
    for(const key of ['h3','frames','turbo','prompt','fps','image_crop','end_image','end_image_crop','segments'])assert.equal(svd[key],undefined);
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
    await ui('clearInput').click();
    assert.equal(await ui('mode').innerText(),'H3 文生视频');
    assert.equal(await ui('end_image').count(),0);
    await ui('prompt').fill('天边云层逐渐散开，风吹过草原。');
    await save();
    await page.reload({waitUntil:'networkidle'});
    await ui('run').click();
    await page.locator('#notice').filter({hasText:'模拟回执'}).waitFor();
    assert.equal(submissions.length,2);
    assert.equal(submissions[1].prompt,'天边云层逐渐散开，风吹过草原。');
    for(const key of ['image','image_crop','end_image','end_image_crop'])
      assert.ok(!(key in submissions[1]));
    const blank=await page.locator('#canvas').evaluate(el=>{
      const rect=el.getBoundingClientRect();
      for(let y=rect.top+90;y<rect.bottom-80;y+=40)
        for(let x=rect.left+130;x<rect.right-130;x+=50){
          const hit=document.elementFromPoint(x,y);
          if(el.contains(hit)&&!hit.closest('.node,button,[data-edge],[data-group]'))return [x,y];
        }
    });
    await page.mouse.dblclick(...blank);
    await page.locator('#menu').getByText('提示词',{exact:true}).click();
    await page.click('#fit');
    const text=page.locator('.node.text [data-ui=prompt]');
    await text.fill('竹林间的日光。');
    const center=async element=>{
      const r=await element.boundingBox();
      return [r.x+r.width/2,r.y+r.height/2];
    };
    await page.mouse.move(...await center(page.locator('.node.text .out')));
    await page.mouse.down();
    await page.mouse.move(...await center(card.locator('.in[data-port=text]')),{steps:8});
    await page.mouse.up();
    await card.locator('.h3-go-text').waitFor();
    assert.equal(await ui('prompt').isEditable(),false);
    assert.equal(await ui('prompt').inputValue(),'竹林间的日光。');
    await text.fill('竹影摇曳。');
    assert.equal(await ui('prompt').inputValue(),'竹影摇曳。');
    await save();
    await page.reload({waitUntil:'networkidle'});
    await ui('run').click();
    await page.locator('#notice').filter({hasText:'模拟回执'}).waitFor();
    assert.equal(submissions[2].prompt,'竹影摇曳。');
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
    assert.equal(submissions.length,3);
    assert.deepEqual(errors,[]);
    console.log('PASS H3 video panel, image and text modes, wired prompts, SVD switch, Turbo, save and undo');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
