// This shelf belongs to the current browser origin. No library data travels
// with the project, and unsent drafts are only stored by explicitly starring.
const KEY='yukiiframe.prompt-shelf.v1', KEEP=60;
const same=(a,b)=>a.kind===b.kind&&a.text===b.text;
const valid=row=>['image','video'].includes(row?.kind)&&typeof row.text==='string'&&
  row.text.length<=2000&&row.text.trim()&&!row.text.includes('\0');

function read(){
  const raw=localStorage.getItem(KEY);
  let data;
  try{data=JSON.parse(raw||'{}');}catch{return {paused:true,rows:[]};}
  const rows=Array.isArray(data?.rows)?data.rows.filter(valid).slice(0,KEEP*2):[];
  return {paused:data?.paused===true,rows:rows.map(({kind,text,used,star})=>({
    kind,text,used:Number.isSafeInteger(used)&&used>0?used:0,star:star===true
  }))};
}

function write(data){
  let recent=0;
  data.rows=data.rows.filter(row=>{
    if(row.used&&++recent>KEEP)row.used=0;
    return row.star||row.used;
  });
  if(!data.rows.length&&!data.paused)localStorage.removeItem(KEY);
  else localStorage.setItem(KEY,JSON.stringify(data));
}

export function rememberPrompt(params){
  try{
    const item={kind:params?.h3?'video':'image',text:params?.prompt?.trim()};
    if(!valid(item))return;
    const data=read();
    if(data.paused)return;
    const star=data.rows.some(row=>same(item,row)&&row.star);
    data.rows=data.rows.filter(row=>!same(item,row));
    data.rows.unshift({...item,used:Date.now(),star});
    write(data);
  }catch{/* Storage permissions and quota must never affect job submission. */}
}

function el(tag,cls,text){
  const node=document.createElement(tag);
  node.className=cls;
  if(text)node.textContent=text;
  return node;
}
function action(cls,label,fn){
  const button=el('button',cls,label);
  button.type='button';
  button.onclick=fn;
  return button;
}
const paths={
  bookmark:'M6 4Q6 3 7 3H17Q18 3 18 4V21L12 17L6 21Z',
  close:'M6 6L18 18M18 6L6 18',
  add:'M5 12H19M12 5V19',
  remove:'M4 6H20M9 6V3H15V6M6 6L7 21H17L18 6M10 10V17M14 10V17',
  search:'M17 10A7 7 0 1 1 3 10A7 7 0 1 1 17 10M15 15L21 21'
};
function icon(name){
  const ns='http://www.w3.org/2000/svg';
  const svg=document.createElementNS(ns,'svg'),path=document.createElementNS(ns,'path');
  svg.setAttribute('viewBox','0 0 24 24');
  svg.setAttribute('aria-hidden','true');
  path.setAttribute('d',paths[name]);
  svg.append(path);
  return svg;
}
function tool(name,label,fn){
  const button=action('ps-'+name,'',fn);
  button.title=label;
  button.setAttribute('aria-label',label);
  button.append(icon(name));
  return button;
}

export function promptShelf(input,kind,apply){
  const button=action('prompt-shelf','词库',()=>open(input,kind,apply));
  button.prepend(icon('bookmark'));
  button.title='打开提示词库 · 最近使用与收藏';
  button.setAttribute('aria-label','打开提示词库');
  button.setAttribute('aria-haspopup','dialog');
  return button;
}

function open(input,kind,apply){
  if(document.getElementById('promptShelf'))return;
  const original=input.value, current={kind,text:original.trim()};
  const panel=el('dialog','ps-panel');
  panel.id='promptShelf';
  panel.setAttribute('aria-label','提示词库');
  const head=el('div','ps-header'),search=el('div','ps-search'),bar=el('div','ps-bar');
  const close=()=>panel.close();
  const save=action('ps-save','收藏当前',()=>toggle(current));
  head.append(el('strong','','提示词库'),save,tool('close','关闭提示词库',close));
  const field=el('input','');
  field.type='search';
  field.placeholder='搜索图片和视频提示词';
  field.setAttribute('aria-label','搜索提示词');
  field.maxLength=2000;
  field.autofocus=true;
  field.oninput=()=>render();
  field.onkeydown=e=>{
    if(e.key==='Enter'&&!e.isComposing)list.querySelector('.ps-use:not(:disabled)')?.click();
  };
  search.append(icon('search'),field);
  let stars=false;
  const recent=action('ps-recent','最近使用',()=>{stars=false;render();});
  const favorites=action('ps-stars','我的收藏',()=>{stars=true;render();});
  const tally=el('span','ps-tally');
  tally.setAttribute('aria-live','polite');
  bar.append(recent,favorites,tally);
  const list=el('div','ps-list');
  const foot=el('div','ps-foot'),check=el('label',''),enabled=el('input','');
  enabled.type='checkbox';
  enabled.onchange=()=>mutate(data=>{data.paused=!enabled.checked;});
  check.append(enabled,'自动记录提示词');
  check.title='仅记录画布已提交的生成任务，不保存草稿';
  const reset=action('ps-reset','清空词库',()=>{confirm.hidden=false;cancel.focus();});
  reset.title='仅删除此浏览器中的词库，不更改项目或生成任务';
  foot.append(check,el('small','','仅此浏览器 · 项目间共享'),reset);
  const confirm=el('div','ps-confirm'),cancel=action('','取消',()=>{confirm.hidden=true;reset.focus();});
  confirm.hidden=true;
  confirm.append(el('span','','清空本地词库和收藏？不会删除生成任务。'),cancel,action('ps-delete','确认清空',()=>{
    if(mutate(data=>{data.rows=[];})){confirm.hidden=true;field.focus();}
  }));
  const status=el('div','ps-status');
  status.setAttribute('role','status');
  panel.append(head,search,bar,list,status,foot,confirm);
  function mutate(change){
    try{
      const data=read();
      if(change(data)===false)return false;
      write(data);
      render(false);
      return true;
    }catch{
      status.textContent='无法保存，请检查浏览器的本地存储权限和剩余空间';
      return false;
    }
  }
  function toggle(item){
    mutate(data=>{
      const row=data.rows.find(entry=>same(entry,item));
      if(!row?.star&&data.rows.filter(entry=>entry.star).length>=KEEP){
        status.textContent='收藏已满，请先取消部分收藏';
        return false;
      }
      if(row)row.star=!row.star;
      else data.rows.unshift({...item,star:true,used:0});
    });
  }
  function use(text){
    if(input.value!==original||!apply(text)){
      status.textContent='编辑内容已变化，请关闭词库后重试';
      return;
    }
    close();
    input.focus({preventScroll:true});
    input.setSelectionRange(text.length,text.length);
  }
  function entry(item){
    const row=el('div','ps-item');
    const append=[original.trimEnd(),item.text].filter(Boolean).join('\n');
    const incompatible=kind==='video'&&/[<>]/.test(item.text);
    const select=action('ps-use','',()=>use(item.text));
    const type=item.kind==='video'?'视频':'图片';
    const meta=el('span','ps-meta');
    meta.append(el('b','ps-'+item.kind,type));
    if(item.used)meta.append(el('span','',new Date(item.used).toLocaleDateString('zh-CN',{month:'short',day:'numeric'})));
    meta.append(incompatible?'含 H3 不支持的尖括号':item.text.length+' 字');
    select.append(meta,el('span','ps-text',item.text));
    select.title=incompatible?'H3 不支持尖括号':'替换当前提示词';
    select.disabled=incompatible;
    const favorite=tool('bookmark',item.star?'取消收藏':'收藏',()=>toggle(item));
    favorite.setAttribute('aria-pressed',String(item.star));
    const long=append.length>input.maxLength;
    const add=tool('add',long?'追加后超出字数上限':'追加到末尾',()=>use(append));
    add.disabled=long||incompatible;
    const remove=tool('remove','从词库移除',()=>mutate(data=>{
      data.rows=data.rows.filter(other=>!same(other,item));
    }));
    row.append(select,favorite,add,remove);
    return row;
  }
  function render(scroll=true){
    status.textContent='';
    confirm.hidden=true;
    let data;
    try{data=read();}catch{
      data={paused:true,rows:[]};
      status.textContent='无法读取本地词库，请检查浏览器存储权限';
    }
    const key=field.value.trim().toLowerCase();
    const rows=data.rows.filter(item=>(stars?item.star:item.used)&&item.text.toLowerCase().includes(key));
    enabled.checked=!data.paused;
    const saved=data.rows.some(row=>same(row,current)&&row.star);
    save.textContent=saved?'已收藏当前':'收藏当前';
    save.setAttribute('aria-pressed',String(saved));
    save.disabled=!valid(current);
    recent.setAttribute('aria-pressed',String(!stars));
    favorites.setAttribute('aria-pressed',String(stars));
    tally.textContent=(rows.length?'点击替换 · ':'')+rows.length+' 条';
    reset.disabled=!data.rows.length;
    const offset=scroll?0:list.scrollTop;
    list.replaceChildren(...rows.map(entry));
    if(!rows.length){
      const empty=el('div','ps-empty');
      empty.append(icon(key?'search':'bookmark'),el('strong','',key?'没有匹配的提示词':stars?'还没有收藏':'暂无使用记录'),
        el('span','',key?'试试更短的关键词':stars?'点击「收藏当前」保存编辑中的提示词':
          data.paused?'历史记录已暂停，仍可手动收藏':'画布提交生成后，这里会保留最近 60 条提示词'));
      list.append(empty);
    }
    list.scrollTop=offset;
  }
  const changed=e=>{if(e.key===KEY||e.key===null)render(false);};
  window.addEventListener('storage',changed);
  panel.onclose=()=>{window.removeEventListener('storage',changed);panel.remove();};
  panel.onclick=e=>{
    if(e.target!==panel)return;
    const rect=panel.getBoundingClientRect();
    if(e.clientX<rect.left||e.clientX>rect.right||e.clientY<rect.top||e.clientY>rect.bottom)close();
  };
  document.body.append(panel);
  render();
  panel.showModal();
}
