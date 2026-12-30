/** Exercise named presets against the actual generator cards and undo stack. */
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
(async()=>{
  const baseURL=process.env.YUKII_URL;
  assert.ok(baseURL&&new URL(baseURL).port!=='7821');
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
    const page=await browser.newPage({baseURL,viewport:{width:1380,height:960}});
    page.setDefaultTimeout(5000);
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.route('**/api/models**',route=>route.fulfill({json:{gpu:{name:'Test'},models:[
      {id:'private-a',name:'Test A',kind:'SD',ready:true,capability:'image'},
      {id:'private-b',name:'Test B',kind:'SD',ready:true,capability:'image'},
      {id:'private-svd',name:'Test SVD',kind:'SVD',ready:true,capability:'video'},
      {id:'private-h3',name:'Test H3',kind:'H3-Video',ready:true,capability:'video',modes:['img2vid','txt2vid']}
    ]}}));
    await page.goto('/',{waitUntil:'networkidle'});
    const panel=page.locator('#modelPresets'),name=panel.locator('input');
    const cmd=text=>panel.getByRole('button',{name:text,exact:true}).click();
    const project=async title=>{
      await page.click('#projects');
      await page.getByRole('button',{name:title,exact:true}).click();
      await page.locator('#panel').waitFor({state:'hidden'});
      await page.click('#fit');
    };
    let card=page.locator('.node.gen');
    const field=key=>card.locator('[data-ui='+key+']');
    const open=async()=>{
      await card.locator('.more').click();
      await page.locator('#menu').getByText('参数预设',{exact:true}).click();
      await panel.waitFor({state:'visible'});
    };
    const create=async label=>{
      await open();
      await name.fill(label);
      await cmd('保存当前');
      await panel.locator('.mp-item strong').waitFor();
      await cmd('关闭');
    };
    await project('文生图模板');
    await field('model').selectOption('private-a');
    await field('steps').fill('17');
    await field('size').selectOption('768x512');
    await create('远景');
    await field('model').selectOption('private-b');
    await open();
    assert.equal(await panel.locator('.mp-item').count(),0);
    await cmd('关闭');
    await field('model').selectOption('private-a');
    await field('steps').fill('9');
    await field('size').selectOption('512x512');
    await field('seed').fill('9876543');
    await open();
    await cmd('改名');
    await name.fill('晨雾');
    await cmd('保存名称');
    assert.equal(await panel.locator('.mp-item strong').textContent(),'晨雾');
    await cmd('应用');
    assert.equal(await field('steps').inputValue(),'17');
    assert.equal(await field('size').inputValue(),'768x512');
    assert.equal(await field('seed').inputValue(),'9876543');
    await page.click('#undo');
    assert.equal(await field('steps').inputValue(),'9');
    assert.equal(await field('size').inputValue(),'512x512');
    await card.locator('.more').click();
    await page.locator('#menu').getByText('新建模型对照',{exact:true}).click();
    await page.locator('#menu').getByRole('button',{name:'Test B',exact:true}).click();
    assert.equal(await page.locator('.node.gen.selected').count(),2);
    assert.deepEqual(await field('model').evaluateAll(els=>els.map(el=>el.value)),['private-a','private-b']);
    assert.deepEqual(await field('seed').evaluateAll(els=>els.map(el=>el.value)),['9876543','9876543']);
    assert.equal(await page.locator('.node.result').count(),2);
    await page.click('#undo');
    assert.equal(await card.count(),1);
    await card.locator('h2').click();
    await page.keyboard.press('Control+d');
    await page.click('#fit');
    await page.keyboard.press('Control+a');
    await card.first().locator('h2').click({button:'right'});
    await page.locator('#menu').getByText('参数预设',{exact:true}).click();
    const batch=panel.locator('.mp-batch input');
    assert.ok(!await batch.isChecked());
    await batch.check();
    await cmd('应用');
    const sizes=()=>field('size').evaluateAll(els=>els.map(el=>el.value));
    assert.deepEqual(await sizes(),['768x512','768x512']);
    await page.click('#undo');
    assert.deepEqual(await sizes(),['512x512','512x512']);
    await project('短片模板');
    card=page.locator('.node.gen.is-video');
    await field('model').selectOption('private-svd');
    await field('segments').selectOption('3');
    await create('三段');
    await field('model').selectOption('private-h3');
    await field('frames').selectOption('39');
    await field('prompt').fill('秘密场景');
    await create('短镜头');
    await field('frames').selectOption('5');
    await field('prompt').fill('另一个镜头');
    await open();
    await cmd('应用');
    assert.equal(await field('prompt').inputValue(),'另一个镜头');
    assert.equal(await field('frames').inputValue(),'39');
    await field('model').selectOption('private-svd');
    await open();
    await cmd('应用');
    assert.equal(await field('segments').inputValue(),'3');
    await open();
    await cmd('移除');
    await cmd('确认移除');
    assert.equal(await panel.locator('.mp-item').count(),0);
    const values=await page.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith('yukiiframe.presets.'))
      .map(k=>k+localStorage[k]));
    assert.equal(values.length,2);
    assert.doesNotMatch(values.join(''),/秘密场景|private-|9876543|seed|prompt|image_crop|end_image/);
    assert.deepEqual(errors,[]);
    console.log('PASS local model presets, privacy, rename, remove, undo and image/SVD/H3 separation');
  }finally{await browser.close();}
})();
