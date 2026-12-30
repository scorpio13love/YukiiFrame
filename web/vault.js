import {request} from './workspace.js';

const labels={image:'图片',video:'视频',audio:'音频'};
function bytes(value){
  let i=0;
  while(value>=1024&&i<3){value/=1024;i++;}
  return (i?value.toFixed(1):value)+' '+['B','KB','MB','GB'][i];
}
function el(root,tag,css,text){
  const node=document.createElement(tag);
  node.className=css;
  if(text!=null)node.textContent=text;
  root.append(node);
  return node;
}
function button(root,css,title,click){
  const b=el(root,'button',css,title);
  b.type='button';b.onclick=click;return b;
}
function release(root){
  for(const n of root.querySelectorAll('video,audio')){
    n.pause();n.removeAttribute('src');n.load();
  }
}
function asset(item){
  const {id,url,name,kind,size_bytes}=item;
  return {id,url,name,kind,size_bytes};
}

export function openVault({insert,current,cast}){
  if(document.querySelector('dialog[open]'))return;
  const dialog=el(document.body,'dialog','vault');
  dialog.id='vault';dialog.setAttribute('aria-label','全局素材中心');
  dialog.innerHTML=`
    <header><strong>素材中心</strong><small class="vt-total"></small>
      <button class="vt-refresh">刷新</button><button class="vt-import">＋ 导入素材</button>
      <input type="file" hidden multiple accept="image/*,video/*,audio/*">
      <button class="vt-close" aria-label="关闭">×</button></header>
    <div class="vt-body">
      <div class="vt-side"><nav></nav><div class="vt-section">文件夹
        <button class="vt-add" aria-label="新建文件夹" title="新建文件夹">＋</button></div>
        <div class="vt-folders"></div></div>
      <section class="vt-content">
        <div class="vt-filter"><input type="search" aria-label="搜索素材" placeholder="名称、文件夹或来源项目">
          <select class="vt-kind" aria-label="素材类型"><option value="">全部类型</option>
          <option value="image">图片</option><option value="video">视频</option><option value="audio">音频</option></select>
          <select class="vt-sort" aria-label="素材排序"><option value="date">最新优先</option>
            <option value="size">最大优先</option><option value="name">名称排序</option></select>
          <button class="vt-similar">查找相似图</button></div>
        <div class="vt-summary"><span></span><button class="vt-remove">移除空文件夹</button>
          <button class="vt-select">选择本页</button></div>
        <div class="vt-scroll"><div class="vt-grid"></div></div>
        <div class="vt-pager"><button class="vt-prev">上一页</button><small></small><button class="vt-next">下一页</button></div>
      </section>
    </div>
    <footer><small role="status"></small><div class="vt-actions">
      <button class="vt-clear">清空</button><button class="vt-rename">改名</button>
      <select class="vt-move" aria-label="移动到文件夹"></select>
      <button class="vt-trash">回收</button><button class="vt-restore">恢复</button>
      <button class="vt-cast">存入参考库</button><button class="vt-place">放到画布</button>
    </div></footer>
    <form class="vt-form" hidden><label for="vt-text"></label><input id="vt-text" type="text" required>
      <button type="button" class="vt-back">取消</button><button class="vt-save">确定</button></form>
    <div class="vt-zoom" hidden><div class="vt-zoom-media"></div><span></span><button class="vt-done">返回</button></div>`;
  const get=s=>dialog.querySelector(s),ui=k=>get('.vt-'+k);
  const query=get('input[type=search]'),file=get('[type=file]'),field=get('[type=text]');
  const status=get('[role=status]'),grid=ui('grid'),form=ui('form');
  const controller=new AbortController(),options={signal:controller.signal};
  const selection=new Map();
  let data={items:[],folders:[]},scope='all',folder='',page=0,same=null,busy=false,rows=[],batch=[];
  const folderMatch=(item,name)=>name?item.folder===name||item.folder?.startsWith(name+'/'):!item.folder;
  const sections=[
    ['all','全部素材',()=>true],['star','★  收藏',i=>i.star],['outputs','生成结果',i=>i.url.startsWith('/outputs/')],
    ['current','当前项目',i=>i.current],['used','已引用',i=>i.uses.length],
    ['loose','未引用',i=>!i.uses.length],['bin','回收站',()=>true]
  ];
  const selected=()=>[...selection.values()];
  function report(message){status.textContent=message;}
  async function task(fn){
    if(busy)return;
    busy=true;
    for(const n of dialog.querySelectorAll('header,.vt-body,.vt-actions,form'))n.inert=true;
    try{await fn();}
    catch(e){if(dialog.open)report(e.message);}
    finally{
      busy=false;
      for(const n of dialog.querySelectorAll('header,.vt-body,.vt-actions,form'))n.inert=false;
      if(!form.hidden)ui('body').inert=true;
    }
  }
  async function load(){
    report('正在检查项目与存档…');
    data=await request('vault',undefined,'GET',options);
    const local=current();
    for(const i of data.items){
      i.current=local.has(i.url);
      if(i.current){if(!i.uses.length)i.uses.push('当前项目');delete i.trash;}
    }
    if(folder&&!data.folders.includes(folder)){folder='';scope='all';}
    ui('total').textContent='本机共享 · '+data.items.length+' 项 · '+bytes(data.items.reduce((a,b)=>a+b.size_bytes,0));
    const placeholder=new Option('移动到…','');
    placeholder.disabled=true;placeholder.selected=true;
    ui('move').replaceChildren(placeholder,new Option('未分类',''));
    for(const f of data.folders)ui('move').add(new Option(f,f));
    change(scope,folder);
  }
  function post(payload){return request('vault',{...payload,version:data.version},'POST',options);}
  async function save(payload){
    await post(payload);
    form.hidden=true;ui('actions').hidden=false;
    ui('import').disabled=ui('refresh').disabled=false;
    if(payload.action==='mkdir'){scope='folder';folder=payload.folder;}
    if(payload.action==='import'){scope='all';folder='';query.value='';ui('kind').value='';}
    await load();
  }
  function change(key,name=''){
    scope=key;folder=name;page=0;same=null;selection.clear();
    ui('scroll').scrollTop=0;
    form.hidden=true;ui('actions').hidden=false;
    render();
  }
  function actions(){
    const list=selected(),bin=scope==='bin';
    ui('actions').hidden=!list.length;
    ui('rename').hidden=bin||list.length!==1;
    ui('move').hidden=ui('trash').hidden=ui('place').hidden=bin;
    ui('restore').hidden=!bin;
    ui('cast').hidden=bin||list.length!==1||list[0].kind!=='image';
    const protectedItems=data.unavailable||list.some(i=>i.uses.length);
    ui('trash').disabled=!!protectedItems;
    ui('select').disabled=!batch.length;
    ui('select').textContent=batch.length&&batch.every(i=>selection.has(i.url))?'取消本页':'选择本页';
    const base=data.unavailable?'部分记录无法检查，清理已暂停':bin?'恢复后会回到原文件夹。回收不释放磁盘空间。':
      scope==='loose'?'仅列出不在项目、存档、参考库或任务中的素材。':'双击查看大图，按选择顺序放到画布。';
    report(list.length?'已选 '+list.length+' 项 · '+bytes(list.reduce((s,i)=>s+i.size_bytes,0))+
      (protectedItems&&!bin?' · 有引用或未完成检查，不能回收':''):base);
    for(const b of grid.querySelectorAll('article')){
      const index=list.findIndex(i=>i.url===b.dataset.url);
      const tick=b.querySelector('.vt-pick');
      tick.textContent=index<0?'+':index+1;
      tick.setAttribute('aria-pressed',String(index>=0));b.classList.toggle('picked',index>=0);
    }
  }
  function choose(i){
    if(selection.has(i.url))selection.delete(i.url);
    else if(selection.size<256)selection.set(i.url,i);
    else return report('一次最多选择 256 项');
    actions();
  }
  function zoom(item){
    release(grid);
    const media=ui('zoom-media');
    media.replaceChildren();
    const n=el(media,item.kind==='image'?'img':item.kind,'');
    if(item.kind==='image')n.alt=item.name;
    else n.controls=true;
    n.src=item.url;
    ui('zoom').querySelector('span').textContent=[item.name,bytes(item.size_bytes),item.folder,...item.uses].filter(Boolean).join(' · ');
    ui('zoom').hidden=false;
    ui('body').inert=true;
    ui('done').focus();
  }
  function closeZoom(){
    release(ui('zoom'));ui('zoom-media').replaceChildren();ui('zoom').hidden=true;
    ui('body').inert=false;
    paint();
  }
  function card(item){
    const root=el(grid,'article','vt-card');
    root.dataset.url=item.url;
    const thumb=button(root,'vt-preview','',()=>choose(item));
    thumb.setAttribute('aria-label','选择 '+item.name);
    thumb.ondblclick=()=>zoom(item);
    if(item.kind==='audio')el(thumb,'strong','','♬');
    else{
      const n=el(thumb,item.kind==='image'?'img':'video','');
      if(item.kind==='image'){n.alt=item.name;n.loading='lazy';}
      else{
        n.preload='metadata';n.muted=true;n.playsInline=true;
        thumb.onpointermove=e=>{
          if(n.duration&&Number.isFinite(n.duration)&&!n.seeking){
            const b=thumb.getBoundingClientRect();
            n.currentTime=Math.max(0,Math.min(.999,(e.clientX-b.left)/b.width))*n.duration;
          }
        };
      }
      n.onerror=()=>{if(n.hasAttribute('src')){n.remove();el(thumb,'small','','无法预览');}};
      n.src=item.url;
    }
    const open=button(root,'vt-open',same?'组 '+same.ids.get(item.url):labels[item.kind],()=>zoom(item));
    open.title='预览原件';
    const tick=button(root,'vt-pick','+',()=>choose(item));
    tick.setAttribute('aria-label','勾选 '+item.name);
    const line=el(root,'div','vt-line');
    el(line,'strong','',item.name).title=item.name;
    if(scope!=='bin'){
      const star=button(line,'vt-star','★',()=>task(async()=>{
        const receipt=await post({action:item.star?'unstar':'star',urls:[item.url]});
        item.star=!item.star;data.version=receipt.version;
        if(scope==='star')selection.delete(item.url);
        render();
      }));
      star.title=item.star?'取消收藏':'加入收藏';star.setAttribute('aria-pressed',String(!!item.star));
    }
    const used=item.uses.length?'已引用 '+item.uses.length:'未引用';
    const sub=el(root,'small','vt-sub',[bytes(item.size_bytes),item.folder||used].join(' · '));
    sub.title=[item.folder,...item.uses].filter(Boolean).join(' · ')||used;
  }
  function paint(){
    const n=48;
    page=Math.max(0,Math.min(page,Math.ceil(rows.length/n)-1));
    batch=rows.slice(page*n,(page+1)*n);
    release(grid);grid.replaceChildren();
    if(!batch.length)el(grid,'div','vt-empty',same?'未找到相似图片':query.value?'没有匹配的素材':
      scope==='bin'?'回收站为空':'这里还没有素材');
    batch.forEach(card);
    ui('summary').querySelector('span').textContent=(same?same.count+' 组相似图 · '+same.scanned+' 张已检查 · 跳过 '+same.skipped+' 张':
      (scope==='folder'?folder||'未分类':sections.find(([key])=>key===scope)[1])+' · '+rows.length+' 项 · '+bytes(rows.reduce((s,i)=>s+i.size_bytes,0)));
    ui('pager').hidden=rows.length<=n;
    ui('pager').querySelector('small').textContent=(page+1)+' / '+Math.ceil(rows.length/n);
    ui('prev').disabled=!page;ui('next').disabled=(page+1)*n>=rows.length;
    ui('similar').textContent=same?'退出相似图':'查找相似图';
    ui('similar').hidden=scope==='bin';
    ui('remove').hidden=scope!=='folder'||!folder;
    actions();
  }
  function render(){
    const all=data.items.filter(i=>!i.trash);
    const nav=get('nav'),folders=ui('folders');
    nav.replaceChildren();folders.replaceChildren();
    function entry(root,key,label,total,name=''){
      const b=button(root,'vt-nav','',()=>{query.value='';ui('kind').value='';change(key,name);});
      b.dataset.scope=key;b.dataset.folder=name;
      el(b,'span','',label);el(b,'small','',total);
      b.setAttribute('aria-pressed',String(key===scope&&name===folder));
      b.title=name||label;
    }
    for(const [key,label,test] of sections)entry(nav,key,label,key==='bin'?data.items.length-all.length:all.filter(test).length);
    for(const f of ['',...data.folders])entry(folders,'folder',f||'未分类',all.filter(i=>folderMatch(i,f)).length,f);
    const q=query.value.trim().toLowerCase();
    const test=scope==='folder'?i=>folderMatch(i,folder):sections.find(([key])=>key===scope)[2];
    rows=(scope==='bin'?data.items.filter(i=>i.trash):all).filter(i=>test(i)&&
      (!ui('kind').value||i.kind===ui('kind').value)&&(!q||[i.name,i.folder,...i.uses].join(' ').toLowerCase().includes(q)));
    if(same)rows=rows.filter(i=>same.ids.has(i.url)).sort((a,b)=>same.ids.get(a.url)-same.ids.get(b.url));
    else if(ui('sort').value==='name')rows.sort((a,b)=>a.name.localeCompare(b.name));
    else if(ui('sort').value==='size')rows.sort((a,b)=>b.size_bytes-a.size_bytes);
    paint();
  }
  function prompt(label,value,limit,run){
    ui('actions').hidden=true;form.hidden=false;ui('body').inert=true;
    ui('import').disabled=ui('refresh').disabled=true;
    form.querySelector('label').textContent=label;
    field.hidden=limit===0;field.required=limit>0;
    if(limit){field.maxLength=limit;field.value=value;field.focus();field.select();}
    else ui('back').focus();
    form.onsubmit=e=>{e.preventDefault();task(()=>run(field.value.trim()));};
  }
  function cancel(){
    form.hidden=true;ui('body').inert=false;
    ui('import').disabled=ui('refresh').disabled=false;
    actions();
  }
  ui('clear').onclick=()=>{selection.clear();actions();};
  ui('select').onclick=()=>{
    const all=batch.every(i=>selection.has(i.url));
    for(const i of batch){
      if(all)selection.delete(i.url);else if(selection.size<256)selection.set(i.url,i);
    }
    actions();
  };
  ui('similar').onclick=()=>{
    if(same){change(scope,folder);return;}
    const urls=(selection.size?selected():rows).filter(i=>i.kind==='image').map(i=>i.url);
    if(urls.length<2||urls.length>256)return report('请筛选或勾选 2 到 256 张图片进行比较');
    task(async()=>{
      report('正在比较 '+urls.length+' 张图片…');
      const {groups,scanned,skipped}=await post({action:'similar',urls});
      same={ids:new Map(),count:groups.length,scanned,skipped};
      groups.forEach((list,i)=>list.forEach(url=>same.ids.set(url,i+1)));
      page=0;selection.clear();render();
      report('按首帧颜色和轮廓粗筛，仅供对照。请先预览再整理。');
    });
  };
  query.oninput=ui('kind').onchange=ui('sort').onchange=()=>change(scope,folder);
  ui('back').onclick=cancel;
  ui('prev').onclick=ui('next').onclick=e=>{page+=e.target===ui('prev')?-1:1;ui('scroll').scrollTop=0;paint();};
  ui('add').onclick=()=>prompt('新建文件夹，子级用 / 分隔',folder?folder+'/':'',163,name=>save({action:'mkdir',folder:name}));
  ui('remove').onclick=()=>prompt('移除空文件夹「'+folder+'」？','',0,()=>save({action:'rmdir',folder}));
  ui('rename').onclick=()=>prompt('仅在素材中心改名',selected()[0].name,128,name=>save({action:'rename',name,urls:[...selection.keys()]}));
  ui('move').onchange=e=>{
    if(e.target.selectedIndex<=0)return;
    const target=e.target.value;e.target.selectedIndex=0;
    task(()=>save({action:'move',urls:[...selection.keys()],folder:target}));
  };
  ui('trash').onclick=()=>prompt('将 '+selection.size+' 项移入回收站？只在素材中心隐藏，原文件保留。','',0,
    ()=>save({action:'trash',urls:[...selection.keys()]}));
  ui('restore').onclick=()=>task(()=>save({action:'restore',urls:[...selection.keys()]}));
  ui('place').onclick=()=>{try{insert(selected().map(asset));dialog.close();}catch(e){report(e.message);}};
  ui('cast').onclick=()=>{const a=asset(selected()[0]);dialog.close();cast(a);};
  ui('refresh').onclick=()=>task(load);
  ui('import').onclick=()=>file.click();
  file.onchange=()=>{
    const files=[...file.files];file.value='';
    if(files.length>256)return report('一次最多导入 256 项');
    task(async()=>{
      const names=Object.create(null),failed=[];
      for(const [i,f] of files.entries()){
        if(!dialog.open)return;
        report('正在导入 '+(i+1)+' / '+files.length);
        try{
          const a=await request('assets',f,'POST',options);
          names[a.url]=a.name.trim().slice(0,128).trim()||'未命名';
        }catch{failed.push(f.name);}
      }
      if(Object.keys(names).length)await save({action:'import',urls:Object.keys(names),folder,names});
      if(failed.length)report(failed.length+' 项导入失败，请检查格式和大小');
    });
  };
  ui('close').onclick=()=>dialog.close();
  ui('done').onclick=closeZoom;
  dialog.oncancel=e=>{
    if(busy&&form.hidden===false){e.preventDefault();return;}
    if(!ui('zoom').hidden){e.preventDefault();closeZoom();}
    else if(!form.hidden){e.preventDefault();cancel();}
  };
  dialog.onclose=()=>{controller.abort();release(dialog);dialog.remove();};
  dialog.showModal();
  task(load);
}
