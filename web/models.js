// The studio owns inventory, defaults and node edits. This view only proposes changes.
window.YukiiModels=(()=>{
  'use strict';
  const types={image:'图片',video:'视频'};
  const filters={all:'全部',...types,ready:'可用',issue:'需处理'};
  const capability=m=>m.capability==='video'?'video':'image';
  const ready=m=>!!m.ready&&!m.checking;
  function size(bytes){
    if(!Number.isFinite(bytes)||bytes<0)return '';
    if(bytes>=2**30)return (bytes/2**30).toFixed(2)+' GiB';
    if(bytes>=2**20)return (bytes/2**20).toFixed(1)+' MiB';
    if(bytes>=1024)return (bytes/1024).toFixed(1)+' KiB';
    return bytes+' B';
  }
  function add(parent,tag,css,text){
    const el=document.createElement(tag);
    if(css)el.className=css;
    if(text!=null)el.textContent=text;
    parent.append(el);
    return el;
  }
  function write(node,value){
    if(node.textContent!==value)node.textContent=value;
  }
  const modes={txt2img:'文生图',img2img:'图生图',img2vid:'图生视频',txt2vid:'文生视频'};
  const stages={waiting_gpu:'等待显卡',loading:'加载模型',sampling:'采样中',decoding:'解码中',saving:'保存中',cancelling:'取消中'};
  const profiles={auto:'自动',lean:'省显存',balanced:'均衡'};
  const occupied=state=>!!(state?.active||state?.queued||state?.releasing);
  function clock(seconds){
    const n=Math.max(0,Math.floor(seconds));
    return Math.floor(n/60)+':'+String(n%60).padStart(2,'0');
  }

  const validLoad=value=>Number.isInteger(value)&&value>=0&&value<=100;
  function gpuWait(parent,stage,startNow){
    const box=add(parent,'div','mm-gpu-wait');
    const head=add(box,'div','mm-wait-head');
    const reason=add(head,'strong','mm-wait-reason');
    const elapsed=add(head,'span','mm-wait-time');
    const details=add(box,'div','mm-wait-details');
    const hint=add(box,'div','mm-wait-hint');
    const open=add(box,'button','mm-start-now','仅本次立即运行');
    const verify=add(box,'div','mm-start-verify');
    add(verify,'div','','跳过本次等待可能使生成变慢，显存不足时也可能失败。');
    const controls=add(verify,'div','mm-actions');
    const back=add(controls,'button','mm-start-back','继续等待');
    const confirm=add(controls,'button','mm-start-confirm','确认运行');
    const error=add(box,'div','mm-start-error');
    error.setAttribute('role','alert');
    open.type=confirm.type=back.type='button';
    stage.tabIndex=-1;
    const reasons={busy:'显卡繁忙',memory:'可用显存不足',both:'显卡繁忙且显存不足',
      recovering:'正在确认显卡已空闲',checking:'正在重新检测显卡'};
    // A confirmation belongs to one uninterrupted wait. Neither a later poll
    // nor a delayed response from an earlier task may authorize a new job.
    let owner=null,armed=null;
    function reset(){
      armed=null;
      verify.hidden=true;
      open.hidden=!owner?.id||!startNow;
      open.disabled=false;
      write(open,'仅本次立即运行');
    }
    open.onclick=()=>{
      if(!owner?.id||owner.pending||!startNow)return;
      armed=owner;
      error.textContent='';
      verify.hidden=false;
      open.hidden=true;
      back.focus({preventScroll:true});
      verify.scrollIntoView({block:'nearest'});
    };
    back.onclick=()=>{reset();open.focus();};
    confirm.onclick=async()=>{
      if(!armed||armed!==owner||!box.isConnected)return;
      const request=armed;
      reset();
      request.pending=true;
      open.disabled=true;
      write(open,'正在请求…');
      try{
        await startNow(request.id);
        if(owner===request)write(open,'已请求立即运行');
      }catch(e){
        if(owner!==request||!box.isConnected)return;
        request.pending=false;
        reset();
        write(error,e?.message||'立即运行失败，请重试');
        if(document.activeElement===document.body)open.focus({preventScroll:true});
      }
    };
    return job=>{
      const waiting=job?.stage==='waiting_gpu';
      const id=waiting?job.id:null;
      if((owner?.id??null)!==id){
        const restore=box.contains(document.activeElement);
        owner=id?{id}:null;
        reset();
        error.textContent='';
        if(restore)stage.focus({preventScroll:true});
      }
      box.hidden=!waiting;
      parent.classList.toggle('mm-waiting',waiting);
      if(!waiting)return;
      const wait=job.gpu_wait||{};
      write(reason,reasons[wait.reason]||reasons.checking);
      write(elapsed,Number.isFinite(job.elapsed)?'已等待 '+clock(job.elapsed):'');
      const values=[];
      if(validLoad(wait.utilization))values.push('GPU '+wait.utilization+'%');
      if(Number.isFinite(wait.free_mb))values.push('可用 '+wait.free_mb+' MiB');
      if(Number.isFinite(wait.required_mb))values.push('目标 '+wait.required_mb+' MiB');
      write(details,values.join(' · '));
      let samples='显卡状态稳定后';
      if(wait.required_samples>0&&wait.reason!=='checking'){
        samples=wait.reason==='recovering'?'连续通过 '+(wait.clear_samples??0)+' / '+wait.required_samples+' 次，达标后':
          '连续通过 '+wait.required_samples+' 次检查后';
      }
      write(hint,samples+'自动运行，仍可在任务处取消。');
    };
  }

  // Keep the same controls while jobs run and the model list is filtered.
  function monitor(root,save,startNow){
    const runtime=add(root,'div','mm-runtime');
    const heading=add(runtime,'div','mm-live');
    const stage=add(heading,'strong','mm-stage');
    stage.setAttribute('role','status');
    const percent=add(heading,'span','mm-percent');
    const queue=add(heading,'span','mm-queue');
    const progress=add(runtime,'progress','mm-progress');
    progress.setAttribute('aria-label','当前生成进度');
    const stats=add(runtime,'div','mm-stats');
    const steps=add(stats,'span','mm-steps');
    const elapsed=add(stats,'span','mm-elapsed');
    const quiet=add(stats,'span','mm-quiet');
    const chunk=add(stats,'span','mm-chunk');
    const release=add(stats,'span','mm-release');
    const updateWait=gpuWait(runtime,stage,startNow);
    const settings=add(root,'details','mm-settings');
    settings.hidden=!save;
    const summary=add(settings,'summary');
    summary.append('推理设置');
    const current=add(summary,'span','mm-current');
    const fields=add(settings,'div','mm-fields');
    function field(cls,label,items){
      const wrap=add(fields,'label','',label);
      const menu=add(wrap,'select',cls);
      for(const [id,title] of Object.entries(items))menu.add(new Option(title,id));
      menu.onchange=()=>{message('');buttons();};
      return menu;
    }
    const profile=field('mm-profile','显存策略',profiles);
    const idle=field('mm-idle','空闲后释放模型',{0:'永不',1:'1 分钟',5:'5 分钟',15:'15 分钟',30:'30 分钟'});
    const limits=add(settings,'p','mm-limits');
    add(settings,'p','mm-explain','H3 图片和视频按可用显存下调预算，尽量为桌面预留 1.5 GiB。实际占用可能超过预算。SVD 分块越小，显存需求越低，采样也可能更慢。');
    const override=add(settings,'p','mm-override');
    const option=add(settings,'label','mm-guard-option');
    const guard=add(option,'input','mm-guard');
    guard.type='checkbox';
    guard.onchange=()=>{message('');buttons();};
    const text=add(option,'span','','显卡繁忙时等待');
    add(text,'small','','H3 图片、H3 视频和 SVD 在显卡繁忙或显存不足时等待，空闲后自动运行。');
    const footer=add(settings,'div','mm-settings-footer');
    const feedback=add(footer,'span','mm-feedback');
    feedback.setAttribute('role','status');
    const apply=add(footer,'button','mm-configure','应用设置');
    apply.type='button';
    apply.onclick=()=>{
      if(apply.disabled)return;
      const options={profile:profile.value,idle_minutes:Number(idle.value)};
      if(typeof state.gpu_guard==='boolean')options.gpu_guard=guard.checked;
      save(options);
    };
    let state,busy='',note='';
    function message(text,failed=false){
      note=text;
      feedback.classList.toggle('mm-failed',failed);
      write(feedback,note);
    }
    function buttons(action=busy){
      busy=action;
      const {value}=profile;
      const cap={auto:7,lean:4,balanced:6}[value];
      const split=state.override??{auto:'1 或 7',lean:1,balanced:2}[value];
      write(limits,'H3 预算上限 '+cap+' GiB　·　SVD 分块 '+split);
      const changed=profile.value!==state.profile||Number(idle.value)!==state.idle_minutes||
        !option.hidden&&guard.checked!==state.gpu_guard;
      const pending=busy==='configure';
      profile.disabled=pending||state.override!=null;
      idle.disabled=pending;
      guard.disabled=pending||option.hidden;
      apply.disabled=!changed||!!busy||occupied(state);
      write(apply,pending?'应用中…':'应用设置');
      if(!note)write(feedback,pending?'':occupied(state)?'空闲后可应用':changed?'尚未应用':'');
    }
    function update(next,accepted){
      // Preserve each pending edit even when another tab changes the other setting.
      if(profile.value!==next.profile&&(accepted||!state||profile.value===state.profile||next.override!=null))
        profile.value=next.profile;
      if(Number(idle.value)!==next.idle_minutes&&(accepted||!state||Number(idle.value)===state.idle_minutes))
        idle.value=next.idle_minutes;
      option.hidden=typeof next.gpu_guard!=='boolean';
      if(!option.hidden&&(accepted||typeof state?.gpu_guard!=='boolean'||guard.checked===state.gpu_guard))
        guard.checked=next.gpu_guard;
      if(accepted)message('已应用');
      else if(state&&(state.profile!==next.profile||state.idle_minutes!==next.idle_minutes||
        state.gpu_guard!==next.gpu_guard))message('');
      state=next;
      const active=state.active,job=active?.stage==='waiting_gpu'?null:active;
      const stageName=active?(modes[active.mode]||'生成')+' · '+(stages[active.stage]||'运行中'):
        state.releasing?'正在释放模型':state.queued?'等待调度':state.loaded?'空闲 · 模型已加载':'空闲 · 未加载模型';
      write(stage,stageName);
      updateWait(active);
      write(queue,'排队 '+state.queued);
      progress.hidden=!job;
      if(job){
        if(Number.isFinite(job.progress))progress.value=Math.min(1,Math.max(0,job.progress));
        else progress.removeAttribute('value');
      }
      write(percent,Number.isFinite(job?.progress)?Math.floor(progress.value*100)+'%':'');
      write(steps,job?.steps>0?(job.step??0)+' / '+job.steps+' 步':'');
      write(elapsed,Number.isFinite(job?.elapsed)?'用时 '+clock(job.elapsed):'');
      write(quiet,Number.isFinite(job?.quiet)?'距上次更新 '+clock(job.quiet):'');
      write(chunk,Number.isFinite(active?.budget_gib)?'H3 显存预算 '+active.budget_gib+' GiB'+
        (active.gpu_peak_mb?' · 整卡峰值 '+(active.gpu_peak_mb/1024).toFixed(1)+' GiB':''):
        active?.stage!=='waiting_gpu'&&state.active_chunk?'当前分块 '+state.active_chunk:'');
      write(release,state.loaded&&!occupied(state)&&(state.idle_minutes===0||Number.isFinite(state.release_in))?
        state.idle_minutes===0?'不自动释放':clock(Math.ceil(state.release_in))+' 后释放':'');
      const policy=state.override!=null?'固定分块 '+state.override:profiles[state.profile];
      write(current,policy+' · '+(state.idle_minutes?state.idle_minutes+' 分钟释放':'不自动释放'));
      write(override,state.override!=null?'环境变量 YUKII_SVD_CHUNK='+state.override+' 优先，视频分块已锁定。':'');
    }
    return {update,buttons,message};
  }

  function create(section,{refresh,unload,select,setDefault,bind,locate,trial,configure,startNow,adapter}){
    const root=add(section,'div','model-manager');
    const device=add(root,'div','mm-device');
    const controls=add(root,'div','mm-actions mm-controls');
    const inference=add(root,'div');
    const alert=add(root,'div','mm-alert');
    alert.setAttribute('role','alert');
    const missingBox=add(root,'div','mm-missing');
    const composer=add(root,'details','mm-composer');
    add(composer,'summary','','组合 LoRA');
    const base=add(add(composer,'label','','底模'),'select','mm-base');
    const stack=add(composer,'div','mm-stack'),layers=[];
    function appendLayer(){
      const box=add(stack,'div','mm-layer');
      const lora=add(add(box,'label','','LoRA'),'select','mm-lora');
      const line=add(box,'div','mm-layer-controls');
      const scale=add(add(line,'label','mm-scale-row','强度'),'input','mm-scale');
      Object.assign(scale,{type:'number',min:'0.05',max:'1.5',step:'0.05',value:'1',required:true});
      const remove=button(line,'mm-drop-layer','移除',()=>{
        const index=layers.findIndex(item=>item.box===box);
        layers.splice(index,1);
        box.remove();
        feedback.textContent='';
        controlState();
        layers[Math.min(index,layers.length-1)].lora.focus();
      });
      layers.push({box,lora,scale,remove});
      lora.onchange=scale.oninput=()=>{feedback.textContent='';controlState();};
      return lora;
    }
    appendLayer();
    const more=button(composer,'mm-add-layer','＋ 添加 LoRA',()=>{
      feedback.textContent='';
      const next=appendLayer();
      adapters();
      next.focus();
    });
    const mix=button(composer,'mm-mix','创建组合',()=>{
      const entries=layers.map(({lora,scale})=>({adapter_id:lora.value,adapter_scale:scale.valueAsNumber}));
      return changeAdapter({base_id:base.value,...(entries.length===1?entries[0]:{adapters:entries})});
    });
    const guidance=add(composer,'div','mm-guidance');
    const feedback=add(composer,'div','mm-mix-status');
    feedback.setAttribute('role','status');
    const bar=add(root,'div','mm-bar');
    const search=add(bar,'input','mm-search');
    search.type='search';
    search.autocomplete='off';
    search.placeholder='搜索模型名称';
    search.setAttribute('aria-label',search.placeholder);
    const group=add(bar,'div','mm-filters');
    group.setAttribute('role','group');
    group.setAttribute('aria-label','筛选模型');
    const result=add(bar,'div','mm-result');
    result.setAttribute('role','status');
    const list=add(root,'div','mm-list');
    const choices=new Map(),expanded=new Set();
    let models=[],defaults={},filter='all',busy='',missingOpen,destroyed=false;
    let editorOnly=false,runtime,state,deviceName,memoryInfo,meter,utilization,load,loadLabel;
    const loaded=new Set();
    const active=()=>!destroyed&&root.parentNode===section;
    function button(parent,css,label,onClick){
      const el=add(parent,'button',css,label);
      el.type='button';
      el.onclick=async()=>{
        if(!active()||!root.contains(el)||el.disabled)return;
        alert.textContent='';
        try{await onClick();}
        catch(error){if(active())alert.textContent=error?.message||'操作失败，请重试';}
      };
      return el;
    }
    function controlState(){
      for(const el of controls.children){
        el.disabled=!!busy||el.dataset.action==='unload'&&occupied(state);
        write(el,busy===el.dataset.action?el.dataset.pending:el.dataset.label);
      }
      controls.setAttribute('aria-busy',String(!!busy));
      runtime?.buttons(busy);
      base.disabled=!!busy;
      const selected=new Set(layers.map(row=>row.lora.value));
      mix.disabled=!!busy||!base.value||selected.has('')||selected.size!==layers.length||
        layers.some(({scale})=>!scale.validity.valid);
      for(const [index,{lora,scale,remove}] of layers.entries()){
        remove.hidden=layers.length===1;
        remove.disabled=scale.disabled=!!busy;
        lora.disabled=!!busy||!base.value;
        lora.setAttribute('aria-label','LoRA '+(index+1));
        scale.setAttribute('aria-label','LoRA '+(index+1)+' 强度');
        remove.setAttribute('aria-label','移除 LoRA '+(index+1));
        for(const opt of lora.options){
          if(opt.value)opt.disabled=opt.hasAttribute('data-unknown')||
            opt.value!==lora.value&&selected.has(opt.value);
        }
      }
      more.disabled=mix.disabled||layers.length>=4||
        !Array.from(layers[0].lora.options).some(o=>o.value&&!o.disabled&&!selected.has(o.value));
      for(const action of list.querySelectorAll('.mm-remove,.mm-remove-confirm'))action.disabled=!!busy;
    }
    function options(input,entries,prompt){
      const old=input.value;
      input.replaceChildren(new Option(prompt,''),...entries.map(m=>new Option(m.label||m.name,m.id)));
      if(entries.some(m=>m.id===old))input.value=old;
    }
    function adapters(){
      const kind=models.find(m=>m.id===base.value)?.kind;
      const family=kind==='LCM'?'SD':kind;
      const matches=models.filter(m=>m.kind==='LoRA'&&m.adapter_family&&m.adapter_family===family);
      for(const {lora} of layers){
        options(lora,matches,matches.length?'选择兼容的 LoRA':'无兼容的 LoRA');
        if(family)for(const m of models){
          if(m.kind!=='LoRA'||m.adapter_family)continue;
          const option=new Option((m.label||m.name)+' · 未识别系列',m.id);
          option.dataset.unknown='';
          lora.add(option);
        }
      }
      guidance.textContent=base.options.length===1?'需要可用的 SD、LCM 或 SDXL 底模。':
        !base.value?'SD 和 LCM 使用 SD 系列 LoRA，SDXL 仅使用 SDXL 系列。':
        !matches.length?'未发现可识别的 '+family+' 系列 LoRA。请添加权重后重新扫描。':
        '最多叠加 4 个 LoRA，强度 0.05 – 1.50。仅保存配置，不修改权重。';
      controlState();
    }
    base.onchange=()=>{
      feedback.textContent='';
      adapters();
      if(!layers.some(item=>item.lora.value)){
        while(layers.length>1)layers.pop().box.remove();
        controlState();
      }
    };
    async function changeAdapter(options){
      if(!adapter||busy||editorOnly)return;
      busy='adapter';
      feedback.textContent='';
      controlState();
      try{
        const result=await adapter(options);
        if(!active()||editorOnly)return;
        if(!options.remove_id){
          const model=models.find(m=>m.id===result?.id);
          feedback.textContent=model?'已创建 '+(model.label||model.name):'已保存组合，请重新扫描确认。';
        }
      }finally{busy='';if(active())controlState();}
    }
    function control(action,label,pending,fn){
      const el=button(controls,'mm-'+action,label,async()=>{
        if(busy)return;
        busy=action;
        controlState();
        try{await fn();}
        finally{busy='';if(active())controlState();}
      });
      Object.assign(el.dataset,{action,label,pending});
      return el;
    }
    function memory(gpu){
      const total=gpu?.total_mb,free=gpu?.free_mb;
      const hasMemory=Number.isFinite(total)&&total>0&&Number.isFinite(free)&&free>=0;
      write(deviceName,gpu?.name||'本机设备');
      if(hasMemory){
        if(!meter){
          meter=document.createElement('meter');
          meter.className='mm-memory';
          meter.setAttribute('aria-label','可用显存');
          memoryInfo.before(meter);
        }
        meter.max=total;
        meter.value=Math.min(free,total);
      }else{meter?.remove();meter=null;}
      write(memoryInfo,hasMemory?'可用显存 '+free+' / '+total+' MiB':'未获取显存信息');
      if(validLoad(gpu?.utilization)){
        if(!utilization){
          utilization=document.createElement('div');
          utilization.className='mm-utilization';
          memoryInfo.after(utilization);
          add(utilization,'span','','GPU 利用率');
          load=add(utilization,'meter','mm-load');
          load.max=100;
          load.setAttribute('aria-label','GPU 利用率');
          loadLabel=add(utilization,'strong');
        }
        load.value=gpu.utilization;
        write(loadLabel,gpu.utilization+'%');
      }else{utilization?.remove();utilization=null;}
    }
    async function apply(settings){
      if(!active()||editorOnly||busy||occupied(state))return;
      const owner=runtime;
      busy='configure';
      owner.message('');
      controlState();
      try{
        const result=await configure(settings);
        if(active()&&runtime===owner){
          if(!result)throw Error('未收到设置回执，请重试');
          updateInference(result,true);
        }
      }catch(e){
        if(active()&&runtime===owner)owner.message(e?.message||'设置失败，请重试',true);
      }finally{
        if(active()&&runtime===owner){busy='';controlState();}
      }
    }
    function updateInference(next,accepted=false){
      if(!active()||editorOnly||!next||!deviceName)return;
      if(!runtime){
        inference.className='mm-inference';
        runtime=monitor(inference,configure&&apply,startNow);
      }
      state=next;
      runtime.update(next,accepted);
      controlState();
      if(next.gpu)memory(next.gpu);
      const ids=next.loaded_ids;
      if(Array.isArray(ids)&&(ids.length!==loaded.size||ids.some(id=>!loaded.has(id)))){
        loaded.clear();
        for(const id of ids)loaded.add(id);
        for(const box of list.querySelectorAll('.mm-card')){
          const badge=box.querySelector('.mm-loaded');
          if(!loaded.has(box.dataset.id))badge?.remove();
          else if(!badge)add(box.querySelector('.mm-badges'),'span','mm-loaded','已加载');
        }
      }
    }
    function overview(gpu){
      const available=models.filter(ready);
      const pictures=available.filter(m=>capability(m)==='image').length;
      const head=add(device,'div','mm-overview');
      add(head,'span','mm-mode','本地推理');
      add(head,'span','mm-total',available.length+' / '+models.length+' 可用');
      deviceName=add(device,'strong','mm-device-name');
      memoryInfo=add(device,'div','mm-device-info');
      meter=utilization=null;
      memory(gpu);
      add(device,'div','mm-device-info','可用图片模型 '+pictures+' 个 · 视频模型 '+(available.length-pictures)+' 个');
      for(const [cap,label] of Object.entries(types)){
        if(!defaults[cap]||models.some(m=>m.id===defaults[cap]&&capability(m)===cap))continue;
        const notice=add(device,'div','mm-orphan');
        add(notice,'span','','未找到默认'+label+'模型');
        button(notice,'mm-default','取消默认',()=>setDefault(cap,''));
      }
    }
    function issues(missing){
      missingBox.replaceChildren();
      const ids=new Set(missing.map(n=>n.id));
      for(const id of choices.keys())if(!ids.has(id))choices.delete(id);
      if(!missing.length){missingOpen=undefined;return;}
      const box=add(missingBox,'details','mm-repair');
      box.open=missingOpen??missing.length<=2;
      box.ontoggle=()=>{if(active()&&root.contains(box))missingOpen=box.open;};
      add(box,'summary','','待指定模型的节点 · '+missing.length);
      missing.forEach(({id,video,name},index)=>{
        const cap=video?'video':'image',type=types[cap]+'节点 '+(index+1);
        const options=models.filter(m=>ready(m)&&capability(m)===cap);
        const row=add(box,'div','mm-issue');
        row.dataset.node=id;
        const heading=add(row,'div','mm-issue-head');
        add(heading,'strong','',type);
        button(heading,'mm-locate','定位节点',()=>locate(id));
        add(row,'div','mm-original',name?'原模型 · '+name:'尚未指定模型');
        const actions=add(row,'div','mm-assign');
        const menu=add(actions,'select','mm-choice');
        menu.setAttribute('aria-label','为'+type+'选择模型');
        menu.add(new Option(options.length?'选择'+types[cap]+'模型':'暂无可用'+types[cap]+'模型',''));
        menu.disabled=!options.length;
        for(const model of options)menu.add(new Option(model.label||model.name,model.id));
        const previous=choices.get(id);
        if(previous&&previous.name===name&&options.some(m=>m.id===previous.model))menu.value=previous.model;
        else choices.delete(id);
        const apply=button(actions,'mm-bind','指定模型',()=>{
          if(menu.value&&options.some(m=>m.id===menu.value))return bind(id,menu.value);
        });
        apply.disabled=!menu.value;
        menu.onchange=()=>{
          choices.set(id,{name,model:menu.value});
          apply.disabled=!menu.value;
          menu.title=menu.selectedOptions[0]?.text||'';
        };
      });
    }
    function components(card,m){
      if(!m.components?.length)return;
      const box=add(card,'details','mm-components');
      const count=m.components.filter(c=>c.ready).length;
      add(box,'summary','','模型组件 · '+count+' / '+m.components.length+' 就绪');
      box.open=expanded.has(m.id);
      box.ontoggle=()=>{
        if(!active()||!root.contains(box))return;
        if(box.open)expanded.add(m.id);else expanded.delete(m.id);
      };
      for(const component of m.components){
        const line=add(box,'div','mm-component');
        add(line,'span','',component.name);
        add(line,'span',component.ready?'mm-good':'mm-note',component.ready?'就绪':component.reason||'缺失');
      }
    }
    function card(parent,m){
      const cap=capability(m),chosen=defaults[cap]===m.id,usable=ready(m);
      const box=add(parent,'div','item mm-card');
      box.dataset.id=m.id;
      const meta=add(box,'div','mm-meta');
      add(meta,'span','mm-kind mm-'+cap,types[cap]);
      add(meta,'span','mm-spec',[m.kind,m.format==='single-file'?'单文件':'',size(m.size_bytes)]
        .filter(Boolean).join(' · '));
      add(meta,'span',usable?'mm-good':'mm-note',usable?'可用':m.checking?'检测中':'需处理');
      add(box,'strong','mm-name',m.label||m.name);
      if(m.provider){
        const labels=(m.modes||[]).filter(key=>Object.hasOwn(modes,key)).map(key=>modes[key]);
        add(box,'div','mm-provider',[m.provider,...labels].join(' · '));
      }
      if(m.kind==='P-H3')add(box,'div','mm-provider','8 步 · 参考图编辑 · 不使用重绘强度');
      if(m.kind==='H3-Video')add(box,'div','mm-provider',
        '24 fps · 立体声 · '+(m.turbo_available?'Turbo LoRA 8 步':'标准采样')+
        (m.vae_precision==='INT8'?' · INT8 VAE · 预算上限 5 GiB':' · FP16 VAE'));
      if(m.kind==='LoRA'&&m.adapter_family)
        add(box,'div','mm-provider','可组合 · '+m.adapter_family+' 系列');
      if(m.base_id){
        const family=models.find(b=>b.id===m.base_id);
        add(box,'div','mm-provider',family?.name||'底模缺失');
        for(const item of m.adapters||[m]){
          const weight=models.find(a=>a.id===item.adapter_id);
          add(box,'div','mm-provider',(weight?.name||'LoRA 缺失')+' · 强度 '+item.adapter_scale);
        }
      }
      const badges=add(box,'div','mm-badges');
      if(chosen)add(badges,'span','mm-chosen','默认'+types[cap]+'模型');
      if(state?loaded.has(m.id):m.loaded)add(badges,'span','mm-loaded','已加载');
      if(!usable)add(box,'div','mm-reason',m.reason||(m.checking?'正在检测 CUDA，请稍候':'暂不支持此模型'));
      components(box,m);
      if(!usable&&!chosen&&!(m.base_id&&adapter))return;
      const row=add(box,'div','mm-actions');
      if(usable&&select)button(row,'mm-use','选用模型',()=>select(m.id));
      if(m.base_id&&adapter){
        const confirm=add(box,'div','mm-remove-note','移除后，使用此组合的本机项目会失去模型绑定，需重新指定。不会删除权重文件。');
        confirm.hidden=true;
        const remove=button(row,'mm-remove','移除组合',()=>{confirm.hidden=false;back.focus();});
        const actions=add(confirm,'div','mm-actions');
        const back=button(actions,'mm-remove-back','取消',()=>{confirm.hidden=true;remove.focus();});
        const accept=button(actions,'mm-remove-confirm','确认移除',()=>changeAdapter({remove_id:m.id}));
        accept.disabled=remove.disabled=!!busy;
      }
      if(!usable&&!chosen)return;
      const star=button(row,'mm-default',chosen?'取消默认':'设为默认',()=>setDefault(cap,chosen?'':m.id));
      star.setAttribute('aria-pressed',String(chosen));
      star.title=chosen?'取消默认'+types[cap]+'模型':'新建'+types[cap]+'节点时优先使用此模型';
    }
    function render(){
      const query=search.value.trim().toLowerCase();
      const matching=models.filter(m=>{
        if(query&&!m.name.toLowerCase().includes(query))return false;
        if(filter==='all')return true;
        if(filter==='ready')return ready(m);
        if(filter==='issue')return !ready(m);
        return capability(m)===filter;
      });
      for(const el of group.children)el.setAttribute('aria-pressed',String(filter===el.dataset.filter));
      result.textContent=query||filter!=='all'?'符合条件的模型 · '+matching.length:'';
      const fragment=document.createDocumentFragment();
      for(const model of matching)card(fragment,model);
      if(!matching.length){
        const empty=add(fragment,'div','mm-empty');
        if(models.length){
          add(empty,'strong','','没有匹配的模型');
          button(empty,'mm-reset','清除筛选',()=>{search.value='';filter='all';render();search.focus();});
        }else{
          add(empty,'strong','','暂无本地模型');
          add(empty,'p','','将模型放入配置的模型目录后重新扫描。');
        }
      }
      list.replaceChildren(fragment);
    }
    function applyFilter(){
      render();
      // A sticky search bar remains visible even deep into a large inventory.
      // Bring the first match back beneath it without hiding an in-view overview.
      const overlap=bar.getBoundingClientRect().bottom-list.getBoundingClientRect().top;
      if(overlap>0)section.scrollTop-=overlap;
    }
    for(const [key,label] of Object.entries(filters)){
      const el=button(group,'mm-filter',label,()=>{filter=key;applyFilter();});
      el.dataset.filter=key;
    }
    search.oninput=applyFilter;
    function update(next){
      if(!active())return;
      const top=section.scrollTop,focus=document.activeElement;
      const model=focus?.closest('.mm-card')?.dataset.id;
      const node=focus?.closest('.mm-issue')?.dataset.node;
      models=next.models||[];
      defaults=next.defaults||{};
      device.replaceChildren();
      editorOnly=controls.hidden=bar.hidden=list.hidden=!!next.editorOnly;
      composer.hidden=editorOnly||!adapter;
      if(!composer.hidden){
        const candidates=models.filter(m=>ready(m)&&!m.base_id&&capability(m)==='image'&&
          ['SD','LCM','SDXL'].includes(m.kind));
        options(base,candidates,'选择底模');
        adapters();
      }
      if(editorOnly||next.inference===null){
        if(busy==='configure')busy='';
        inference.replaceChildren();
        inference.className='';
        runtime=state=null;
        loaded.clear();
        controlState();
      }
      if(editorOnly){
        controls.replaceChildren();
        list.replaceChildren();
        issues([]);
        add(device,'strong','mm-device-name','仅编辑模式');
        add(device,'p','',next.editorHint||'剪辑版可继续编辑和导出。');
        add(device,'strong','mm-device-name','切换运行版本');
        add(device,'p','','先确认项目已保存。使用同一 Compose 项目名启动 CPU 或 GPU 版，即可继续使用当前项目和素材。');
      }else{
        overview(next.inference?.gpu||state?.gpu||next.gpu);
        if(!controls.children.length){
          if(trial)control('trial','本机试跑','打开试跑…',trial).title='在独立项目中试跑文生图、图生图或图生视频';
          control('refresh','重新扫描模型','正在扫描…',refresh);
          control('unload','释放模型','正在释放…',unload).id='unload';
          controlState();
        }
        if(next.inference)updateInference(next.inference);
        issues(next.missing||[]);
        render();
        const replacement=model?[...list.children].find(el=>el.dataset.id===model):
          node?[...missingBox.querySelectorAll('.mm-issue')].find(el=>el.dataset.node===node):null;
        const target=replacement&&[...replacement.querySelectorAll('button,select,summary')]
          .find(el=>el.tagName===focus.tagName&&el.className===focus.className);
        target?.focus({preventScroll:true});
      }
      section.scrollTop=top;
    }
    function destroy(){
      destroyed=true;
      root.remove();
      models=[];
      choices.clear();
      expanded.clear();
    }
    return {update,updateInference,destroy};
  }
  return {create};
})();
