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
    const {openLibrary}=await import('/library.js');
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
    const actions=[];
    const open=()=>{
      section.replaceChildren();
      section.scrollTop=0;
      openLibrary({section,doc,media,commit:()=>actions.push('commit'),notify:()=>{},
        openImport:()=>actions.push('import'),preview:url=>actions.push('preview '+url),
        putAsset:(a,nav)=>actions.push('canvas '+a.id+' '+nav),toCut:a=>actions.push('clip '+a.id),
        locate:n=>actions.push('locate '+n.id)});
    };
    window.fixture={doc,actions,open,before:JSON.stringify(doc)};
    open();
  });
}

(async()=>{
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
    const page=await browser.newPage({viewport:{width:1024,height:768}});
    page.setDefaultTimeout(5000);
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await setup(page);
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
    console.log('Library filtering, metadata, usage counts, location, lazy previews and layout OK');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
