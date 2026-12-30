/** Playwright regression tests, isolated from the user's library and model runtime. */
const assert=require('node:assert/strict');
const path=require('node:path');
const {chromium}=require('playwright');

async function setup(page){
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
  const wave=Buffer.alloc(1644);
  wave.write('RIFF');wave.write('WAVEfmt ',8);wave.write('data',36);
  for(const [offset,value] of [[4,1636],[16,16],[24,8000],[28,16000],[40,1600]])wave.writeUInt32LE(value,offset);
  for(const [offset,value] of [[20,1],[22,1],[32,2],[34,16]])wave.writeUInt16LE(value,offset);
  await page.route('**/*',route=>{
    const url=new URL(route.request().url());
    if(url.origin!=='http://localhost')return route.abort();
    if(url.pathname==='/')return route.fulfill({
      contentType:'text/html',
      body:'<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="studio.css">'+
           '<link rel="stylesheet" href="library.css"><aside id="panel"><h2>项目素材</h2><section></section></aside>'
    });
    if(url.pathname.startsWith('/stills/'))return route.fulfill({contentType:'image/png',body:png});
    if(['/audio','/video'].includes(url.pathname))return route.fulfill({contentType:'audio/wav',body:wave});
    const file=url.pathname.slice(1);
    if(!['studio.css','library.css','library.js','graph.js'].includes(file))return route.abort();
    return route.fulfill({path:path.join(__dirname,'..','web',file)});
  });
  await page.goto('http://localhost/');
  await page.evaluate(async()=>{
    const {openLibrary,compareMedia}=await import('/library.js');
    const {media}=await import('/graph.js');
    const section=document.querySelector('#panel section');
    const image={url:'/stills/main',kind:'image',id:'original',name:'Pines.PNG'};
    const video={url:'/video',kind:'video',id:'film',name:'窗外小屋'};
    const assets=Array.from({length:30},(_,i)=>({
      url:'/stills/'+i,kind:'image',id:'v'+i,name:'长名称'.repeat(50)+i
    }));
    const doc={
      assets:[...assets,video,image],
      nodes:[{id:'one',type:'asset',asset:image},{id:'gen',type:'gen',versions:[image,video]},
        {id:'two',type:'result',pinned:'original'},{id:'three',type:'result'}],
      edges:[{from:'gen',to:'two',port:'result'},{from:'gen',to:'three',port:'result'}],
      timeline:{clips:[{url:image.url,kind:'image'},{url:image.url,kind:'image'}],
        audio:[{url:'/audio',kind:'audio',name:'森林',id:'clip',assetId:'sound'}]}
    };
    const actions=[],messages=[],batches=[];
    const notify=text=>messages.push(text);
    const open=()=>{
      section.replaceChildren();
      section.scrollTop=0;
      openLibrary({section,doc,media,commit:()=>actions.push('commit'),notify,
        addMany:items=>new Promise((resolve,reject)=>batches.push({items,resolve,reject})),
        openImport:()=>actions.push('import'),preview:url=>actions.push('preview '+url),
        putAsset:(a,nav)=>actions.push('canvas '+a.id+' '+nav),toCut:a=>actions.push('clip '+a.id),
        locate:n=>actions.push('locate '+n.id)});
    };
    window.fixture={doc,actions,open,before:JSON.stringify(doc),messages,compareMedia,notify,batches};
    open();
  });
}

async function gridView(page){
  const button=name=>page.getByRole('button',{name,exact:true});
  const cards=page.locator('.lib-card'),film=cards.filter({hasText:'窗外小屋'});
  const image=cards.filter({hasText:'Pines.PNG'}),tile=film.locator('.lib-expand');
  const grid=button('缩略网格'),list=button('详情列表');
  const before=await page.evaluate(()=>JSON.stringify(fixture.doc));
  assert.equal(await list.getAttribute('aria-pressed'),'true');
  await grid.click();
  assert.equal(await cards.last().locator('img').getAttribute('src'),null);
  assert.equal(await film.locator('.lib-actions').isVisible(),false);
  assert.equal(await film.locator('video').evaluate(v=>v.controls),false);
  assert.ok((await cards.nth(1).boundingBox()).x>(await cards.first().boundingBox()).x);
  await tile.press('Enter');
  assert.equal(await tile.getAttribute('aria-expanded'),'true');
  assert.ok(await film.locator('video').evaluate(v=>v.controls));
  assert.ok(await film.locator('.lib-actions').isVisible());
  await tile.press('Escape');
  assert.equal(await tile.getAttribute('aria-expanded'),'false');
  assert.ok(await tile.evaluate(btn=>document.activeElement===btn));
  await button('显示更多').click();
  const anchor=cards.nth(14);
  await anchor.evaluate(card=>{
    const section=card.closest('section');
    section.scrollTop+=card.getBoundingClientRect().top-document.querySelector('.lib-head').getBoundingClientRect().bottom-8;
  });
  await list.click();
  assert.equal(await cards.count(),33);
  assert.ok(await anchor.evaluate(card=>{
    const rect=card.getBoundingClientRect();
    return rect.top>=document.querySelector('.lib-head').getBoundingClientRect().bottom&&
      rect.bottom<=card.closest('section').getBoundingClientRect().bottom;
  }));
  await image.locator('.lib-compare').click();
  await button('多选').click();
  await grid.click();
  await film.locator('.lib-expand').click();
  assert.equal(await tile.getAttribute('aria-pressed'),'true');
  await image.locator('.lib-expand').click();
  await button('图片').click();
  await list.click();
  assert.equal(await cards.count(),24);
  assert.equal(await image.locator('.lib-compare').getAttribute('aria-pressed'),'true');
  assert.equal(await image.locator('.lib-select').innerText(),'2');
  await grid.click();
  await page.evaluate(()=>fixture.open());
  assert.equal(await grid.getAttribute('aria-pressed'),'true');
  for(const width of [320,360,1024]){
    await page.setViewportSize({width,height:768});
    assert.ok(await page.locator('#panel section').evaluate(el=>el.scrollWidth<=el.clientWidth));
  }
  await list.click();
  assert.equal(await page.evaluate(()=>JSON.stringify(fixture.doc)),before);
}

async function tagMedia(page){
  const button=name=>page.getByRole('button',{name,exact:true});
  const cards=page.locator('.lib-card');
  const filter=page.locator('.lib-tag-filter');
  const search=page.getByRole('searchbox');
  const image=cards.filter({hasText:'Pines.PNG'});
  const video=cards.filter({hasText:'窗外小屋'});
  const input=page.getByLabel('新标签',{exact:true});
  const info=()=>page.evaluate(()=>fixture.doc.assetInfo['/stills/main']);
  const add=async text=>{await input.fill(text);await input.press('Enter');};
  const wide='🌲'.repeat(24);
  const expected=['景别','夜 景','<img src=x>',wide,...Array.from({length:8},(_,i)=>'标记'+i)];
  const before=await page.evaluate(()=>JSON.stringify(fixture.doc));
  assert.ok(await filter.isHidden());
  await image.locator('.lib-tag-edit').click();
  await add('  景别， 夜 景, <img src=x> ，景别， ,');
  assert.equal(await image.locator('.lib-tags img').count(),0);
  assert.deepEqual((await info()).tags,expected.slice(0,3));
  await add('夜 景,景别');
  assert.equal((await info()).tags.length,3);
  await add(wide+'🌲');
  assert.equal((await info()).tags.length,3);
  assert.match(await page.evaluate(()=>fixture.messages.at(-1)),/24/);
  await add(wide);
  await add(expected.slice(4).join(','));
  await add('第十三个');
  assert.match(await page.evaluate(()=>fixture.messages.at(-1)),/12/);
  assert.deepEqual((await info()).tags,expected);
  await input.press('Escape');
  assert.equal(await image.locator('.lib-tag').count(),12);
  await video.locator('.lib-tag-edit').click();
  await video.locator('.lib-tag-reuse').selectOption('景别');
  await video.locator('.lib-tag-edit').click();
  await image.getByRole('button',{name:'收藏',exact:true}).click();
  await image.getByText('改名',{exact:true}).click();
  await page.getByLabel('项目内别名').fill('片头');
  await page.getByLabel('项目内别名').press('Enter');
  assert.deepEqual(await info(),{tags:expected,name:'片头',favorite:true});
  await page.evaluate(()=>fixture.open());
  await filter.selectOption('景别');
  assert.equal(await cards.count(),2);
  await button('多选').click();
  await video.locator('.lib-select').click();
  await button('只看收藏').click();
  assert.equal(await cards.count(),1);
  await cards.locator('.lib-select').click();
  await cards.locator('.lib-compare').click();
  await button('取消对比').click();
  await search.fill('夜 景');
  assert.equal(await cards.count(),1);
  assert.equal(await page.locator('.lib-count-selected').innerText(),'已选 2 项');
  await page.setViewportSize({width:320,height:770});
  assert.ok(await page.locator('#panel section').evaluate(el=>el.scrollWidth<=el.clientWidth));
  await button('取消多选').click();
  await button('清除筛选').click();
  const renamed=cards.filter({hasText:'片头'});
  await renamed.getByRole('button',{name:'筛选标签 夜 景'}).click();
  assert.equal(await filter.inputValue(),'夜 景');
  assert.equal(await cards.count(),1);
  await renamed.locator('.lib-tag-edit').click();
  await renamed.getByRole('button',{name:'删除标签 夜 景'}).click();
  assert.equal(await filter.inputValue(),'');
  assert.equal(await cards.count(),24);
  await renamed.locator('.lib-tag-edit').click();
  for(let i=0;i<11;i++)await renamed.locator('.lib-tag-remove').first().click();
  assert.deepEqual(await info(),{name:'片头',favorite:true});
  await renamed.getByRole('button',{name:'取消收藏',exact:true}).click();
  await renamed.getByText('改名',{exact:true}).click();
  await page.getByLabel('项目内别名').fill('');
  await page.getByLabel('项目内别名').press('Enter');
  await video.locator('.lib-tag-edit').click();
  await video.locator('.lib-tag-remove').click();
  assert.ok(await filter.isHidden());
  assert.equal(await page.evaluate(()=>JSON.stringify(fixture.doc)),before);
  await page.setViewportSize({width:1024,height:768});
  await page.evaluate(()=>fixture.open());
}

async function selectInOrder(page){
  const button=name=>page.getByRole('button',{name,exact:true});
  const cards=page.locator('.lib-card');
  const search=page.getByRole('searchbox');
  const input=page.getByLabel('项目内别名');
  const image=cards.filter({hasText:'Pines.PNG'});
  const film=cards.filter({hasText:'窗外小屋'});
  const selected=page.locator('.lib-count-selected');
  const insert=page.locator('.lib-insert');
  const countBatches=()=>page.evaluate(()=>fixture.batches.length);
  await button('多选').click();
  assert.ok(await insert.isDisabled());
  await button('视频').click();
  await film.locator('.lib-select').click();
  assert.equal(await film.locator('.lib-select').innerText(),'1');
  await button('音频').click();
  assert.equal(await cards.count(),1);
  assert.equal(await cards.locator('.lib-select').count(),0);
  await button('图片').click();
  await search.fill('pines');
  await image.locator('.lib-preview').click();
  assert.equal(await image.locator('.lib-select').innerText(),'2');
  await button('收藏').click();
  await button('改名').click();
  await input.fill('林间别名');
  await input.press('Enter');
  await button('对比').click();
  await button('取消对比').click();
  await button('加入时间线').click();
  assert.equal(await page.evaluate(()=>fixture.actions.at(-1)),'clip original');
  await button('清除筛选').click();
  await film.locator('.lib-select').click();
  const renamed=cards.filter({hasText:'林间别名'});
  assert.equal(await renamed.locator('.lib-select').innerText(),'1');
  await film.locator('.lib-select').click();
  assert.equal(await selected.innerText(),'已选 2 项');
  await button('只看收藏').click();
  assert.equal(await cards.count(),1);
  assert.equal(await selected.innerText(),'已选 2 项');
  for(const width of [320,360,1280]){
    await page.setViewportSize({width,height:700});
    assert.ok(await page.locator('#panel section').evaluate(el=>el.scrollWidth<=el.clientWidth));
  }

  await insert.click();
  assert.ok(await insert.isDisabled());
  await insert.dispatchEvent('click');
  assert.equal(await countBatches(),1);
  assert.deepEqual(await page.evaluate(()=>fixture.batches[0].items.map(a=>[a.id,a.kind,a.name])),[
    ['original','image','林间别名'],['film','video','窗外小屋']
  ]);
  await page.evaluate(()=>{
    fixture.batches[0].items[0].name='修改副本';
    fixture.batches[0].resolve(false);
  });
  assert.equal(await selected.innerText(),'已选 2 项');
  assert.equal(await page.evaluate(()=>fixture.doc.assets.at(-1).name),'Pines.PNG');
  await insert.click();
  await page.evaluate(()=>fixture.batches[1].reject(Error('素材解码失败')));
  assert.equal(await page.evaluate(()=>fixture.messages.at(-1)),'素材解码失败');
  assert.equal(await selected.innerText(),'已选 2 项');
  await insert.click();
  await page.evaluate(()=>fixture.batches[2].resolve(true));
  await button('多选').waitFor();
  assert.ok(await insert.isHidden());
  await button('多选').click();
  assert.equal(await selected.innerText(),'已选 0 项');
  await renamed.locator('.lib-select').click();
  await button('取消多选').click();
  await button('多选').click();
  assert.equal(await selected.innerText(),'已选 0 项');

  // A delayed failure cannot notify, clear or disable a replacement panel.
  await renamed.locator('.lib-select').click();
  await insert.click();
  await page.evaluate(()=>fixture.open());
  await button('多选').click();
  await film.locator('.lib-select').click();
  await page.evaluate(()=>fixture.batches[3].reject(Error('旧项目回调')));
  assert.notEqual(await page.evaluate(()=>fixture.messages.at(-1)),'旧项目回调');
  assert.equal(await selected.innerText(),'已选 1 项');
  assert.ok(await insert.isEnabled());
  await page.keyboard.press('Escape');
  assert.ok(await insert.isHidden());
  assert.equal(await countBatches(),4);
}

async function compareImages(page){
  const button=name=>page.getByRole('button',{name,exact:true});
  const dialog=page.locator('#mediaCompare');
  const cards=page.locator('.lib-card');
  const before=await page.evaluate(()=>JSON.stringify(fixture.doc));
  await cards.filter({hasText:'Pines.PNG'}).getByText('对比',{exact:true}).click();
  await cards.filter({hasText:'窗外小屋'}).getByText('对比 B').click();
  assert.equal(await dialog.count(),0);
  assert.match(await page.evaluate(()=>fixture.messages.at(-1)),/两张图片或两段视频/);
  await page.getByRole('searchbox').fill('长名称');
  const launch=cards.first().locator('.lib-compare');
  await launch.click();
  await dialog.waitFor();
  assert.equal(await dialog.locator('img').count(),2);
  assert.equal(await dialog.locator('.mc-label strong').first().innerText(),'Pines.PNG');
  const slide=dialog.getByRole('slider',{name:'分割位置'});
  await slide.press('ArrowRight');
  assert.equal(await slide.inputValue(),'51');
  await slide.press('Home');
  assert.equal(await slide.inputValue(),'0');
  await button('居中').click();
  assert.equal(await slide.inputValue(),'50');
  const box=await slide.boundingBox();
  await page.mouse.move(box.x+box.width*.5,box.y+box.height*.5);
  await page.mouse.down();
  await page.mouse.move(box.x+box.width*.25,box.y+box.height*.5,{steps:6});
  await page.mouse.up();
  assert.ok(Math.abs(Number(await slide.inputValue())-25)<=1);
  const clips=()=>dialog.locator('img').evaluateAll(images=>images.map(img=>getComputedStyle(img).clipPath));
  const original=await clips();
  assert.notEqual(original[0],original[1]);
  await button('交换 A / B').click();
  assert.deepEqual(await clips(),original.reverse());
  for(const width of [320,600,1280]){
    await page.setViewportSize({width,height:700});
    assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth&&el.scrollHeight<=el.clientHeight));
  }
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'detached'});
  assert.ok(await launch.evaluate(btn=>document.activeElement===btn));
  assert.equal(await page.evaluate(()=>JSON.stringify(fixture.doc)),before);
  await button('清除筛选').click();
}

async function compareVideos(page){
  // Locally encoded 32 × 18 VP8 color ramp, 12 frames at 4 fps. No network, audio or GPU.
  const webm='GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAALWEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHGTbuMU6uEElTDZ1OsggEYTbuMU6uEHFO7a1OsggLA7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmoCrXsYMPQkBNgIRMYXZmV0GETGF2ZkSJiECncAAAAAAAFlSua82uAQAAAAAAAETXgQFzxYgAAAAAAAAAAZyBACK1nIN1bmSIgQCGhVZfVlA4g4EBI+ODhA7msoDghrCBILqBElXugQDsAQAAAAAAAAIAABJUw2e1c3OyY8CLY8WIAAAAAAAAAAFnyKFFo4hEVVJBVElPTkSHkzAwOjAwOjAzLjAwMDAwMDAwMAAfQ7Z1QWjngQCjuIEAAICQAgCdASogABIAAEcIhYWIhYSIAgICdaoCB/kV3mD+/sj0//Xo//PR/+ej/P9+6DLOGcwAo6CBAPoAEQIABRCsABgM0M1Wp/uQY5IAAPtFN9d4tKMcXKOYgQH0ANEBAAUQrAAYAB5R//QAhl5o+0AAo5iBAu4A0QEABRCsABgAHlH/9ACGXmj7QACjmIED6ADRAQAFEKwAGAAeUf/0AIZeaPtAAKOYgQTiANEBAAUQrAAYAB5R//QAhl5o+0AAo5iBBdwA0QEABRCsABgAHlH/9ACGXmj7QACjm4EG1gDRAQAFEBAUYACRR//QBCiRYP6/x2zmAKOZgQfQAPEBAAUQrAAYAB5R//QAh/2AAPtAAKOZgQjKAPEBAAUQrAAYAB5R//QAh/2AAPtAAKOYgQnEANEBAAUQrAAYAB5R//QAhl5o+0AAo5iBCr4A0QEABRCsABgAHlH/9ACGXmj7QAAcU7trkbuPs4EAt4r3gQHxggFS8IED';
  await page.evaluate(base64=>{
    const {compareMedia,notify}=fixture;
    const clip=new Blob([Uint8Array.from(atob(base64),c=>c.charCodeAt(0))],{type:'video/webm'});
    const first=Object.freeze({name:'样片一',kind:'video',url:URL.createObjectURL(clip),meta:'Seed 12 · 4 步'});
    const last=Object.freeze({name:'样片二',kind:'video',url:URL.createObjectURL(clip),meta:'Seed 42 · 6 步'});
    if(compareMedia(first,first,{notify})!==null)throw Error('Duplicate media accepted');
    const dialog=compareMedia(first,last,{notify});
    fixture.pair=[first,last];
    fixture.players=[...dialog.querySelectorAll('video')];
  },webm);
  const dialog=page.locator('#mediaCompare');
  const button=name=>dialog.getByRole('button',{name,exact:true});
  const slider=dialog.getByRole('slider',{name:'同步定位'});
  await page.waitForFunction(()=>fixture.players.every(v=>v.readyState>=2));
  assert.equal(await slider.getAttribute('max'),'3');
  assert.ok(await page.evaluate(()=>fixture.players.every(v=>v.videoWidth===32&&v.muted)));
  assert.deepEqual(await dialog.locator('.mc-label small').allTextContents(),['Seed 12 · 4 步','Seed 42 · 6 步']);
  await slider.fill('0.75');
  await page.waitForFunction(()=>fixture.players.every(v=>!v.seeking&&Math.abs(v.currentTime-.75)<.02));
  await button('播放').click();
  await page.waitForFunction(()=>fixture.players.every(v=>!v.paused&&v.currentTime>1));
  await button('暂停').click();
  assert.ok(await page.evaluate(()=>{
    const [a,b]=fixture.players;
    return a.paused&&b.paused&&Math.abs(a.currentTime-b.currentTime)<.1;
  }));
  await button('交换 A / B').click();
  assert.ok(await page.evaluate(()=>{
    const [a,b]=fixture.players;
    return a.getBoundingClientRect().x>b.getBoundingClientRect().x&&a.currentTime>1;
  }));
  await slider.press('Space');
  await page.waitForFunction(()=>fixture.players.every(v=>!v.paused));
  await button('关闭对比').click();
  await dialog.waitFor({state:'detached'});
  assert.ok(await page.evaluate(()=>{
    for(const asset of fixture.pair)URL.revokeObjectURL(asset.url);
    return fixture.players.every(v=>v.paused&&!v.hasAttribute('src'));
  }));
}

(async()=>{
  const browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-gpu','--disable-accelerated-video-decode']});
  try{
    const page=await browser.newPage({viewport:{width:1024,height:768}});
    page.setDefaultTimeout(5000);
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await setup(page);
    await gridView(page);
    const button=name=>page.getByRole('button',{name,exact:true});
    const cards=page.locator('.lib-card');
    const find=text=>cards.filter({hasText:text});
    const search=page.getByRole('searchbox');
    const image=find('Pines.PNG');
    const rename=page.getByRole('textbox',{name:'项目内别名'});
    assert.equal(await cards.count(),24);
    await image.locator('img[src]').waitFor();
    assert.equal(await cards.last().locator('img').getAttribute('src'),null);
    await button('导入本地素材').click();
    await image.locator('img').click();
    assert.match(await image.innerText(),/画布 2 处.*时间线 2 段/);
    await image.getByText('定位').click();
    await button('生成结果 · 节点 03').click();
    await image.getByRole('button',{name:'收藏'}).click();
    await button('只看收藏').click();
    assert.equal(await cards.count(),1);
    await button('改名').click();
    await rename.fill('冬天 <b>小屋</b>');
    await rename.press('Enter');
    assert.equal(await cards.locator('b').count(),0);
    assert.equal(await cards.locator('.lib-title').textContent(),'冬天 <b>小屋</b>');
    await button('改名').click();
    assert.equal(await rename.inputValue(),'冬天 <b>小屋</b>');
    await rename.fill('不保存');
    await rename.press('Escape');
    await button('放到画布').click();
    await button('加入时间线').click();
    await search.fill('pInES');
    assert.equal(await cards.count(),1);
    await search.fill('冬天');
    assert.equal(await cards.count(),1);
    await button('视频').click();
    assert.equal(await cards.count(),0);
    await button('清除筛选').click();
    await button('显示更多').click();
    assert.equal(await cards.count(),33);
    await button('音频').click();
    assert.equal(await cards.count(),1);
    assert.match(await cards.innerText(),/画布 0 处.*时间线 1 段/);
    await button('加入时间线').click();
    await button('视频').click();
    await button('定位').click();
    assert.deepEqual(await page.evaluate(()=>fixture.actions),[
      'import','preview /stills/main','locate two','commit','commit','canvas original false',
      'clip original','clip sound','locate three'
    ]);
    await page.evaluate(()=>fixture.open());
    await button('只看收藏').click();
    assert.equal(await cards.count(),1);
    await button('改名').click();
    await rename.fill(' ');
    await button('保存').click();
    assert.equal(await cards.locator('.lib-title').textContent(),'Pines.PNG');
    await button('取消收藏').click();
    assert.equal(await cards.count(),0);
    assert.ok(await page.evaluate(()=>{
      const {assetInfo,...content}=fixture.doc;
      return !Object.keys(assetInfo).length&&JSON.stringify(content)===fixture.before;
    }));
    await button('清除筛选').click();
    await tagMedia(page);
    await compareImages(page);
    await compareVideos(page);
    await selectInOrder(page);
    for(const width of [320,360,768,1280]){
      await page.setViewportSize({width,height:700});
      assert.ok(await page.locator('#panel section').evaluate(el=>el.scrollWidth<=el.clientWidth),width+'px overflow');
    }
    await page.evaluate(()=>{
      document.querySelector('audio').pause=()=>fixture.paused=true;
      document.querySelector('#panel').hidden=true;
    });
    assert.ok(await page.evaluate(()=>fixture.paused));
    assert.deepEqual(errors,[]);
    console.log('Library filters, project tags, metadata, references, lazy previews, comparisons and ordered batch selection OK');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
