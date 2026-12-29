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

  function create(section,{refresh,unload,select,setDefault,bind,locate,trial}){
    const root=add(section,'div','model-manager');
    const device=add(root,'div','mm-device');
    const controls=add(root,'div','mm-actions mm-controls');
    const alert=add(root,'div','mm-alert');
    alert.setAttribute('role','alert');
    const missingBox=add(root,'div','mm-missing');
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
        el.disabled=!!busy;
        el.textContent=busy===el.dataset.action?el.dataset.pending:el.dataset.label;
      }
      controls.setAttribute('aria-busy',String(!!busy));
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
    function overview(gpu){
      const total=gpu?.total_mb,free=gpu?.free_mb;
      const hasMemory=Number.isFinite(total)&&total>0&&Number.isFinite(free)&&free>=0;
      const available=models.filter(ready);
      const pictures=available.filter(m=>capability(m)==='image').length;
      const head=add(device,'div','mm-overview');
      add(head,'span','mm-mode','本地推理');
      add(head,'span','mm-total',available.length+' / '+models.length+' 可用');
      add(device,'strong','mm-device-name',gpu?.name||'本机设备');
      if(hasMemory){
        const meter=add(device,'meter','mm-memory');
        meter.max=total;
        meter.value=Math.min(free,total);
        meter.setAttribute('aria-label','可用显存');
      }
      add(device,'div','mm-device-info',hasMemory?'可用显存 '+free+' / '+total+' MB':'未获取显存信息');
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
      add(meta,'span','mm-spec',[m.kind,size(m.size_bytes)].filter(Boolean).join(' · '));
      add(meta,'span',usable?'mm-good':'mm-note',usable?'可用':m.checking?'检测中':'需处理');
      add(box,'strong','mm-name',m.label||m.name);
      if(m.loaded||chosen){
        const badges=add(box,'div','mm-badges');
        if(m.loaded)add(badges,'span','mm-loaded','已加载');
        if(chosen)add(badges,'span','mm-chosen','默认'+types[cap]+'模型');
      }
      if(!usable)add(box,'div','mm-reason',m.reason||(m.checking?'正在检测 CUDA，请稍候':'暂不支持此模型'));
      components(box,m);
      if(!usable&&!chosen)return;
      const row=add(box,'div','mm-actions');
      if(usable&&select)button(row,'mm-use','选用模型',()=>select(m.id));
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
      controls.hidden=bar.hidden=list.hidden=!!next.editorOnly;
      if(next.editorOnly){
        controls.replaceChildren();
        list.replaceChildren();
        issues([]);
        add(device,'strong','mm-device-name','仅编辑模式');
        add(device,'p','',next.editorHint||'剪辑版可继续编辑和导出。');
        add(device,'strong','mm-device-name','切换运行版本');
        add(device,'p','','先确认项目已保存。使用同一 Compose 项目名启动 CPU 或 GPU 版，即可继续使用当前项目和素材。');
      }else{
        overview(next.gpu);
        if(!controls.children.length){
          if(trial)control('trial','本机试跑','打开试跑…',trial).title='在独立项目中试跑文生图、图生图或图生视频';
          control('refresh','重新扫描模型','正在扫描…',refresh);
          control('unload','释放模型','正在释放…',unload).id='unload';
          controlState();
        }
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
    return {update,destroy};
  }
  return {create};
})();
