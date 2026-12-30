/** Isolated Chrome model-manager tests. No service, model files, network or GPU. */
const assert=require('node:assert/strict');
const path=require('node:path');
const {chromium}=require('playwright');

async function setup(page){
  await page.route('**/*',route=>{
    const {origin,pathname}=new URL(route.request().url());
    if(origin!=='http://localhost')return route.abort();
    if(pathname==='/')return route.fulfill({contentType:'text/html',
      body:'<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/studio.css">'+
        '<link rel="stylesheet" href="/models.css"><script src="/models.js"></script>'+
        '<aside id="panel"><h2>模型与设备</h2><section></section></aside>'});
    if(!['/models.js','/studio.css','/models.css'].includes(pathname))return route.abort();
    return route.fulfill({path:path.join(__dirname,'..','web',pathname.slice(1))});
  });
  await page.goto('http://localhost/');
  await page.evaluate(()=>{
    const section=document.querySelector('#panel section');
    const name='<img src=x onerror="throw Error(1)">';
    const state={
      models:[
        {id:'paint',name:'Studio SDXL',kind:'SDXL',ready:true,loaded:true,size_bytes:5*2**30},
        {id:'test',name:'Test SVD',kind:'SVD',ready:false,checking:true,capability:'video',reason:'正在检测 CUDA'},
        {id:'film',name:'Motion One',capability:'video',kind:'SVD',ready:true,size_bytes:512*2**20},
        {id:'unsafe"]',name:name+'长名称'.repeat(24),kind:'SD',ready:false,reason:'缺少组件 '+name,
          components:[{name:'UNet',ready:true},{name,ready:false,reason:'缺少配置 '+name}]}
      ],
      gpu:{name:'NVIDIA Test',free_mb:6144,total_mb:8192},
      editorHint:'剪辑版可继续编辑和导出，生成图片需切换到 CPU 或 GPU 版。',
      defaults:{image:'paint',video:''},missing:[{id:'A',video:false,name},{id:'B',video:true,name:''}]
    };
    const calls=[];
    const update=()=>panel.update(state);
    const act=kind=>new Promise((resolve,reject)=>{
      calls.push([kind]);
      f.done=()=>{update();resolve();};
      f.reject=reject;
    });
    const panel=YukiiModels.create(section,{
      refresh:()=>act('refresh'),unload:()=>act('unload'),
      adapter:async options=>{
        calls.push(['adapter',options]);
        if(f.failAdapter)throw Error('组合失败，请检查底模');
        if(options.remove_id)state.models=state.models.filter(m=>m.id!==options.remove_id);
        else state.models.push({...options,id:'mix',name:'Summer',kind:'LCM',ready:true});
        update();
        return {id:'mix'};
      },
      configure:options=>new Promise((resolve,reject)=>{
        calls.push(['configure',options]);
        f.applied=resolve;
        f.failed=reject;
      }),
      select:id=>calls.push(['select',id]),
      setDefault:(cap,id)=>{calls.push(['setDefault',cap,id]);state.defaults[cap]=id;update();},
      locate:id=>calls.push(['locate',id]),
      bind:(id,model)=>{calls.push(['bind',id,model]);state.missing=state.missing.filter(n=>n.id!==id);update();}
    });
    window.f={section,panel,state,update,calls,name};
    update();
  });
}

async function inference(page){
  const field=cls=>page.locator('.mm-'+cls);
  const profile=field('profile'),idle=field('idle'),apply=field('configure');
  const initial={profile:'auto',idle_minutes:5,override:null,active_chunk:null,loaded:true,
    releasing:false,release_in:75.8,queued:0,active:null,loaded_ids:['paint'],
    gpu:{name:'GPU Test',free_mb:1024,total_mb:8192}};
  const send=(update={})=>page.evaluate(state=>f.panel.updateInference(state),{...initial,...update});
  await page.evaluate(state=>{f.state.inference=state;f.update();},initial);
  assert.equal(await field('inference').count(),1);
  assert.equal(await field('release').innerText(),'1:16 后释放');
  assert.equal(await field('device-name').innerText(),'GPU Test');
  assert.equal(await field('memory').evaluate(m=>m.value),1024);
  assert.equal(await field('loaded').count(),1);
  assert.ok(await profile.isHidden());
  await field('settings').locator('summary').click();
  assert.equal(await profile.inputValue(),'auto');
  assert.equal(await idle.inputValue(),'5');
  assert.ok(await apply.isDisabled());
  await profile.selectOption('lean');
  await idle.selectOption('15');
  await apply.click();
  assert.deepEqual(await page.evaluate(()=>f.calls.at(-1)),['configure',{profile:'lean',idle_minutes:15}]);
  assert.ok(await profile.isDisabled()&&await apply.isDisabled());
  await page.evaluate(()=>f.failed(Error('任务刚刚开始，请稍后重试')));
  assert.match(await field('feedback').innerText(),/请稍后重试/);
  assert.ok(await apply.isEnabled());
  await page.evaluate(()=>{
    f.focus=document.querySelector('.mm-idle');f.focus.focus();
    f.card=document.querySelector('.mm-card');
    f.choice=document.querySelector('.mm-choice');
  });
  const job={mode:'img2vid',stage:'sampling',id:'0123',step:4,steps:20,elapsed:83.5,quiet:2,progress:.2};
  await send({active:job,queued:2,active_chunk:2,loaded_ids:['film']});
  assert.equal(await field('stage').innerText(),'图生视频 · 采样中');
  assert.match(await field('queue').innerText(),/2/);
  assert.match(await field('steps').innerText(),/4 \/ 20/);
  assert.equal(await field('percent').innerText(),'20%');
  assert.match(await field('chunk').innerText(),/2/);
  assert.match(await field('elapsed').innerText(),/1:23/);
  assert.match(await field('quiet').innerText(),/0:02/);
  assert.equal(await field('release').textContent(),'');
  assert.ok(await field('progress').evaluate(el=>el.value===.2&&getComputedStyle(el).position==='static'));
  assert.ok(await apply.isDisabled()&&await page.locator('#unload').isDisabled());
  assert.equal(await page.locator('.mm-card[data-id="film"] .mm-loaded').count(),1);
  assert.equal(await page.locator('.mm-card[data-id="paint"] .mm-loaded').count(),0);
  assert.ok(await page.evaluate(()=>f.focus===document.activeElement&&f.card.isConnected&&f.choice.isConnected));
  assert.equal(await profile.inputValue(),'lean');
  assert.equal(await idle.inputValue(),'15');
  for(const [stage,text] of Object.entries({loading:'加载模型',decoding:'解码中',saving:'保存中',cancelling:'取消中'})){
    await send({active:{...job,stage}});
    assert.ok((await field('stage').innerText()).includes(text));
  }
  await send({queued:1});
  assert.ok(await apply.isDisabled());
  await send({releasing:true});
  assert.ok(await apply.isDisabled());
  assert.equal(await field('stage').innerText(),'正在释放模型');
  await page.evaluate(()=>f.update());
  assert.equal(await profile.inputValue(),'lean');
  assert.equal(await idle.inputValue(),'15');
  assert.ok(await apply.isEnabled());
  await apply.click();
  await page.evaluate(s=>f.applied(s),{...initial,profile:'lean',idle_minutes:15});
  assert.equal(await field('feedback').innerText(),'已应用');
  assert.ok(await apply.isDisabled());
  await send({profile:'balanced',override:7});
  assert.ok(await profile.isDisabled()&&await idle.isEnabled());
  assert.match(await field('override').innerText(),/YUKII_SVD_CHUNK=7/);
  await idle.selectOption('0');await apply.click();
  assert.deepEqual(await page.evaluate(()=>f.calls.at(-1)),['configure',{profile:'balanced',idle_minutes:0}]);
  await page.evaluate(s=>f.applied(s),{...initial,profile:'balanced',idle_minutes:0,override:7});
  assert.equal(await field('release').innerText(),'不自动释放');
  await send({loaded:false,loaded_ids:[],gpu:{name:'CPU',total_mb:0,free_mb:0}});
  assert.equal(await field('memory').count(),0);
  assert.equal(await field('loaded').count(),0);
  assert.ok(await profile.isEnabled());
  await send({active:job,active_chunk:7,override:7});
  for(const [width,height] of [[320,610],[250,410]]){
    await page.setViewportSize({width,height});
    assert.ok(await page.evaluate(()=>f.section.scrollWidth<=f.section.clientWidth+1));
  }
  await page.setViewportSize({width:1280,height:900});
  await send();
  await idle.selectOption('30');await apply.click();
  await page.evaluate(s=>{
    f.state.editorOnly=true;f.update();
    f.applied(s);f.panel.updateInference(s);
  },initial);
  assert.equal(await field('inference').count(),0);
  await page.evaluate(()=>{f.state.editorOnly=false;delete f.state.inference;f.update();});
  assert.ok(await page.locator('#unload').isEnabled());
  assert.equal(await field('inference').count(),0);
}

async function inventory(page){
  const panel=page.locator('#panel');
  const cards=panel.locator('.item');
  const status=panel.locator('.mm-total');
  const search=panel.getByRole('searchbox',{name:'搜索模型名称'});
  const filter=name=>panel.locator('.mm-filters').getByRole('button',{name,exact:true});
  assert.equal(await page.getByText('模型与设备',{exact:true}).count(),1);
  assert.equal(await cards.count(),4);
  assert.equal(await status.innerText(),'2 / 4 可用');
  assert.match(await panel.innerText(),/可用显存 6144 \/ 8192 MiB/);
  assert.equal(await panel.locator('meter').evaluate(m=>m.value/m.max),.75);
  assert.match(await cards.first().innerText(),/5.00 GiB/);
  assert.match(await cards.first().innerText(),/已加载/);
  assert.match(await cards.nth(2).innerText(),/512.0 MiB/);
  assert.equal(await cards.nth(1).getByRole('button').count(),0);
  assert.match(await cards.nth(1).innerText(),/正在检测 CUDA/);
  await cards.last().locator('summary').click();
  assert.match(await cards.last().innerText(),/缺少配置 <img/);
  assert.equal(await panel.locator('img').count(),0);
  assert.deepEqual(await page.evaluate(()=>f.calls),[]);
  await filter('图片').click();
  assert.equal(await cards.count(),2);
  await filter('视频').click();
  assert.equal(await cards.count(),2);
  await filter('可用').click();
  assert.equal(await cards.count(),2);
  await filter('需处理').click();
  assert.equal(await cards.count(),2);
  await search.fill('  Svd ');
  assert.equal(await cards.count(),1);
  assert.match(await cards.first().innerText(),/Test SVD/);
  await page.evaluate(()=>{f.state.gpu.free_mb=8192;f.update();});
  assert.equal(await search.inputValue(),'  Svd ');
  assert(await search.evaluate(el=>el===document.activeElement));
  await filter('图片').click();
  assert.equal(await cards.count(),0);
  await panel.getByRole('button',{name:'清除筛选'}).click();
  assert.equal(await cards.count(),4);
  assert.equal(await search.inputValue(),'');
  const refresh=panel.locator('.mm-refresh'),unload=panel.locator('#unload');
  await refresh.click();
  assert(await unload.isDisabled()&&await refresh.isDisabled());
  await page.evaluate(()=>{
    Object.assign(f.state.models[1],{ready:true,checking:false,reason:''});
    f.update();
    document.querySelector('#unload').click();
    f.done();
  });
  assert.equal(await status.innerText(),'3 / 4 可用');
  assert.deepEqual(await page.evaluate(()=>f.calls),[['refresh']]);
  await panel.locator('.item').filter({hasText:'Test SVD'}).getByRole('button',{name:'选用模型'}).click();
  assert.deepEqual(await page.evaluate(()=>f.calls.at(-1)),['select','test']);
  await panel.getByText('释放模型',{exact:true}).click();
  assert(await refresh.isDisabled());
  await page.evaluate(()=>{f.state.models[0].loaded=false;f.done();});
  assert.equal(await panel.locator('.mm-loaded').count(),0);
  await refresh.click();
  await page.evaluate(()=>f.reject(Error('扫描暂不可用')));
  assert.equal(await panel.getByRole('alert').innerText(),'扫描暂不可用');
  assert(await refresh.isEnabled()&&await unload.isEnabled());
}

async function choices(page){
  const card=id=>page.locator('.mm-card[data-id="'+id+'"]');
  const missing=id=>page.locator('.mm-missing [data-node="'+id+'"]');
  const calls=()=>page.evaluate(()=>f.calls);
  await card('film').getByRole('button',{name:'设为默认'}).click();
  assert.deepEqual((await calls()).at(-1),['setDefault','video','film']);
  assert.equal(await page.locator('.mm-default[aria-pressed=true]').count(),2);
  await card('paint').getByRole('button',{name:'取消默认'}).click();
  assert.deepEqual((await calls()).at(-1),['setDefault','image','']);
  assert.deepEqual(await page.evaluate(()=>f.state.defaults),{image:'',video:'film'});
  const chooser=missing('B').locator('select'),apply=missing('B').locator('.mm-bind');
  const values=el=>Array.from(el.options,o=>o.value);
  assert.deepEqual(await chooser.evaluate(values),['','test','film']);
  assert.deepEqual(await missing('A').locator('select').evaluate(values),['','paint']);
  assert(await apply.isDisabled());
  await chooser.selectOption('film');
  assert(!(await calls()).some(x=>x[0]==='bind'));
  await page.evaluate(()=>f.update());
  assert.equal(await chooser.inputValue(),'film');
  await page.evaluate(()=>{f.state.models[2].ready=false;f.update();});
  assert.equal(await chooser.inputValue(),'');
  assert(await apply.isDisabled());
  assert.equal(await card('film').locator('.mm-use').count(),0);
  await card('film').getByRole('button',{name:'取消默认'}).click();
  await missing('B').getByRole('button',{name:'定位节点'}).click();
  assert.deepEqual((await calls()).at(-1),['locate','B']);
  await chooser.selectOption('test');
  await apply.click();
  assert.deepEqual((await calls()).filter(x=>x[0]==='bind'),[['bind','B','test']]);
  assert.equal(await missing('B').count(),0);
  await page.evaluate(()=>{f.state.defaults.video='removed';f.update();});
  await page.locator('.mm-orphan').getByRole('button',{name:'取消默认'}).click();
  assert.deepEqual((await calls()).at(-1),['setDefault','video','']);
}

async function adapters(page){
  await page.evaluate(()=>{
    f.state.models=[
      {id:'base',kind:'SD',ready:true,provider:'diffusers-image',modes:['txt2img','img2img']},
      {id:'xl',kind:'SDXL',ready:true},
      {id:'fast',kind:'LCM',format:'single-file',ready:true},
      {id:'h3',kind:'P-H3',ready:true},
      {id:'blocked',kind:'SD',ready:false},
      {id:'bad',kind:'H3',ready:false,adapter_family:'SD'},
      {id:'video',kind:'SVD',capability:'video',ready:true,provider:'diffusers-svd',modes:['img2vid']},
      {id:'sd',kind:'LoRA',ready:false,adapter_family:'SD'},
      {id:'sdxl',kind:'LoRA',ready:false,adapter_family:'SDXL'},
      {id:'unknown',kind:'LoRA',ready:false}
    ].map(m=>({...m,name:m.id}));
    f.update();
  });
  const field=name=>page.locator('.mm-'+name);
  const base=field('base'),lora=field('lora'),scale=field('scale'),mix=field('mix');
  const available=select=>select.evaluate(el=>Array.from(el.options).filter(o=>!o.disabled&&o.value).map(o=>o.value));
  const calls=()=>page.evaluate(()=>f.calls.filter(c=>c[0]==='adapter').map(c=>c[1]));
  assert.match(await page.locator('[data-id=base] .mm-provider').innerText(),/diffusers-image · 文生图 · 图生图/);
  assert.match(await page.locator('[data-id=fast] .mm-spec').innerText(),/单文件/);
  assert.match(await page.locator('[data-id=h3] .mm-provider').innerText(),/8 步 · 参考图编辑/);
  assert.match(await page.locator('[data-id=video] .mm-provider').innerText(),/diffusers-svd · 图生视频/);
  await field('composer').locator('summary').click();
  assert.deepEqual(await available(base),['base','xl','fast']);
  assert.ok(await mix.isDisabled());
  await base.selectOption('xl');
  assert.deepEqual(await available(lora),['sdxl']);
  await lora.selectOption('sdxl');
  await base.selectOption('base');
  assert.equal(await lora.inputValue(),'');
  assert.deepEqual(await available(lora),['sd']);
  await base.selectOption('fast');
  assert.ok(await lora.locator('option[value=unknown]').evaluate(o=>o.disabled));
  await lora.selectOption('sd');
  for(const value of ['0','0.04','0.18','1.51','']){
    await scale.fill(value);
    assert.ok(await mix.isDisabled());
  }
  for(const value of ['0.05','1.50','0.65']){
    await scale.fill(value);
    assert.ok(await mix.isEnabled());
  }
  await page.evaluate(()=>{f.failAdapter=true;});
  await mix.click();
  assert.match(await field('alert').innerText(),/组合失败/);
  await page.evaluate(()=>{f.failAdapter=false;});
  await mix.click();
  assert.deepEqual((await calls()).at(-1),{base_id:'fast',adapter_id:'sd',adapter_scale:.65});
  assert.match(await field('mix-status').innerText(),/Summer/);
  assert.deepEqual(await available(base),['base','xl','fast']);
  assert.equal(await scale.inputValue(),'0.65');
  assert.equal(await page.locator('[data-id=sd] .mm-use').count(),0);
  await field('remove').click();
  assert.match(await field('remove-note').innerText(),/失去模型绑定.*不会删除权重/);
  await field('remove-back').click();
  assert.equal((await calls()).length,2);
  await field('remove').click();
  await field('remove-confirm').click();
  assert.deepEqual((await calls()).at(-1),{remove_id:'mix'});
  assert.equal(await field('remove').count(),0);
  assert.equal(await page.locator('[data-id=sd]').count(),1);
  assert.ok(await field('add-layer').isDisabled());
  await page.evaluate(()=>{
    for(const id of ['sky','waves','rocks','other'])
      f.state.models.push({name:id,id,kind:'LoRA',adapter_family:'SD',ready:false});
    f.update();
  });
  const entries=[{adapter_id:'sd',adapter_scale:.65}];
  for(const [name,value] of [['sky',.25],['waves',1],['rocks',1.5]]){
    const i=entries.length;
    await field('add-layer').click();
    assert.ok(await mix.isDisabled());
    assert.ok(!(await available(lora.nth(i))).includes('sd'));
    await lora.nth(i).selectOption(name);
    await scale.nth(i).fill(String(value));
    entries.push({adapter_id:name,adapter_scale:value});
  }
  assert.ok(await field('add-layer').isDisabled());
  await base.selectOption('base');
  assert.equal(await lora.count(),4);
  await mix.click();
  assert.deepEqual((await calls()).at(-1),{base_id:'base',adapters:entries});
  assert.match(await page.locator('[data-id=mix]').innerText(),/sky · 强度 0.25/);
  assert.deepEqual(await available(base),['base','xl','fast']);
  await field('drop-layer').nth(1).click();
  assert.equal(await lora.nth(1).inputValue(),'waves');
  assert.ok((await available(lora.nth(1))).includes('sky'));
  await page.setViewportSize({width:250,height:500});
  assert.ok(await page.evaluate(()=>f.section.scrollWidth<=f.section.clientWidth+1));
  await base.selectOption('xl');
  assert.equal(await lora.count(),1);
  assert.ok(await mix.isDisabled());
  await page.evaluate(()=>{f.state.editorOnly=true;f.update();});
  assert.ok(await field('composer').isHidden());
}

async function layoutAndModes(page){
  await page.evaluate(()=>{
    f.state.models.push(...Array.from({length:20},(_,i)=>({id:'extra'+i,name:'Example '+i,ready:true})));
    f.update();
    f.section.scrollTop=f.section.scrollHeight;
  });
  await page.locator('[data-filter=ready]').click();
  assert(await page.evaluate(()=>document.querySelector('.mm-card').getBoundingClientRect().top>=
    document.querySelector('.mm-bar').getBoundingClientRect().bottom-1));
  await page.locator('[data-filter=all]').click();
  for(const [width,height] of [[320,540],[250,390]]){
    await page.setViewportSize({width,height});
    assert(await page.locator('#panel').evaluate(el=>el.getBoundingClientRect().left>=0));
    assert(await page.evaluate(()=>f.section.scrollWidth<=f.section.clientWidth+1));
    assert(await page.evaluate(()=>f.section.scrollHeight>f.section.clientHeight));
    await page.locator('.mm-card').last().scrollIntoViewIfNeeded();
    assert(await page.evaluate(()=>f.section.scrollTop>0));
  }
  await page.evaluate(()=>{
    f.state.gpu={name:'未检测到 NVIDIA 显卡',free_mb:0,total_mb:0};
    f.state.models=[];
    f.update();
  });
  assert.equal(await page.locator('meter').count(),0);
  assert.match(await page.locator('#panel').innerText(),/暂无本地模型/);
  assert(await page.locator('.mm-choice').isDisabled());
  await page.evaluate(()=>{f.state.editorOnly=true;f.update();});
  assert.match(await page.locator('#panel').innerText(),/剪辑版可继续编辑和导出/);
  assert.equal(await page.locator('#unload').count(),0);
  assert.equal(await page.locator('.mm-issue').count(),0);
  assert(await page.locator('.mm-search').isHidden());
  await page.evaluate(()=>{f.state.editorOnly=false;f.update();});
  await page.locator('.mm-refresh').click();
  await page.evaluate(()=>{
    f.section.textContent='其他侧栏';
    f.panel.destroy();
    f.done();
    f.update();
  });
  assert.equal(await page.locator('#panel section').innerText(),'其他侧栏');
}

(async()=>{
  const browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-gpu']});
  try{
    const page=await browser.newPage({viewport:{width:1280,height:900}});
    page.setDefaultTimeout(4500);
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await setup(page);
    await inventory(page);
    await choices(page);
    await inference(page);
    await layoutAndModes(page);
    await page.setViewportSize({width:1280,height:900});
    await setup(page);
    await adapters(page);
    assert.deepEqual(errors,[]);
    console.log('Model panel: inventory, defaults, binding, inference settings, live updates, narrow screens and editor mode passed.');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
