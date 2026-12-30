import {capture} from './template-graph.js';
import {preview} from './template-preview.js';
import {request} from './workspace.js';
import {upload as uploadAsset} from './imports.js';

function add(host,tag,cls,text){
  const el=document.createElement(tag);
  if(cls)el.className=cls;
  if(text!=null)el.textContent=text;
  host.append(el);
  return el;
}

export function openTemplates({doc,ids,canSave,saveSelection,images=[],insert}){
  const dialog=add(document.body,'dialog','');
  dialog.id='templateLibrary';
  dialog.setAttribute('aria-labelledby','tpl-title');
  const header=add(dialog,'div','tpl-header');
  add(header,'h2','','画布模板').id='tpl-title';
  add(header,'span','','本机共享');
  const close=add(header,'button','tpl-close','×');
  close.setAttribute('aria-label','关闭模板库');
  const body=add(dialog,'div','tpl-body');
  const side=add(body,'div','tpl-side'),actions=add(side,'div','tpl-actions');
  const search=add(side,'input','tpl-query');
  search.placeholder='搜索模板';search.type='search';search.setAttribute('aria-label',search.placeholder);
  const list=add(side,'div','tpl-list');
  const detail=add(body,'div','tpl-detail');
  const head=add(detail,'div','tpl-heading');
  const content=add(detail,'div','tpl-content');
  const footer=add(detail,'div','tpl-footer');
  const message=add(dialog,'div','tpl-message');
  message.setAttribute('role','status');
  const file=add(dialog,'input','tpl-file');
  file.hidden=true;file.type='file';file.accept='.json,application/json';
  let entries=[],active='',current,controller,busy=false,screen='';
  // Bindings are private to this dialog. Rename, review and export always
  // receive the original template, even when a draft is incomplete.
  const drafts=new Map();
  function report(text,success=false){
    message.toggleAttribute('data-success',success);
    message.textContent=text||'';
  }
  function dispose(){
    controller?.abort();
    current?.dispose();
    controller=current=null;
  }
  function done(){
    if(busy)return;
    dispose();
    drafts.clear();
    dialog.close();dialog.remove();
  }
  close.onclick=done;
  dialog.oncancel=e=>{e.preventDefault();done();};
  // Serialize storage actions. A late response must never replace another edit.
  async function work(fn){
    if(busy)return;
    busy=body.inert=close.disabled=true;
    dialog.setAttribute('aria-busy','true');
    report('');
    try{await fn();}
    catch(e){report(e.message||'模板操作失败，请重试');}
    finally{
      busy=body.inert=close.disabled=false;
      dialog.removeAttribute('aria-busy');
    }
  }
  function button(host,text,cls,fn){
    const b=add(host,'button',cls,text);
    b.type='button';b.onclick=fn;
    return b;
  }
  const save=button(actions,'保存选区','tpl-save',()=>work(create));
  save.disabled=!canSave;
  save.title=canSave?'将选中的生成节点存为模板':'请先在画布选中至少一个生成节点';
  button(actions,'导入模板','tpl-import',()=>file.click());
  function reset(mode,id=''){
    if(screen==='insert'&&current)drafts.get(active).bindings=current.read();
    dispose();
    active=id;screen=mode;
    head.replaceChildren();content.replaceChildren();footer.replaceChildren();
    content.scrollTop=0;
    report('');
    for(const el of list.querySelectorAll('button'))el.setAttribute('aria-pressed',String(el.dataset.id===id));
  }
  function renderList(){
    list.replaceChildren();
    const q=search.value.trim().toLowerCase();
    for(const entry of entries){
      if(!entry.name.toLowerCase().includes(q))continue;
      const b=button(list,'','tpl-entry',()=>work(()=>open(entry.id)));
      b.dataset.id=entry.id;
      b.setAttribute('aria-pressed',String(entry.id===active));
      add(b,'strong','',entry.name).title=entry.name;
      const hint=[entry.stills&&entry.stills+' 个图片生成',entry.videos&&entry.videos+' 个视频生成',
        entry.images&&entry.images+' 张参考图'].filter(Boolean);
      add(b,'small','',hint.join(' · '));
    }
    if(!list.childElementCount)add(list,'p','',entries.length?'没有匹配的模板':'本机还没有模板');
  }
  search.oninput=renderList;
  function empty(){
    reset('empty');
    const box=add(content,'div','tpl-empty');
    const flow=add(box,'div','tpl-flow');
    for(const text of ['提示词','图片生成','结果','图生视频'])add(flow,'span','',text);
    add(box,'h3','','把常用的节点组合留给下个项目');
    add(box,'p','','在画布选中生成节点，或右键镜头组，选择「存为模板」。下次插入时可以换提示词和参考图。');
    add(box,'p','','已有模板文件？点「导入模板」查看内容。');
    add(footer,'small','','保存、导入和插入模板都不会启动生成。');
  }
  async function refresh(id){
    entries=(await request('templates')).templates;
    search.value='';
    renderList();
    if(id||entries.length)await open(id||entries[0].id);
    else empty();
  }
  function show(data,mode){
    dispose();
    content.replaceChildren();content.scrollTop=0;
    controller=new AbortController();
    const {signal}=controller;
    let draft;
    if(mode==='insert'){
      draft=drafts.get(active)??{uploads:new Map()};
      drafts.set(active,draft);
    }
    const check=()=>{
      const b=footer.querySelector('.tpl-insert');
      if(b)b.disabled=!current?.ready();
    };
    const choices=draft?.uploads.size?[...images,...draft.uploads.values()]:images;
    current=preview(content,data,{mode,images:choices,initial:draft?.bindings,notify:report,onChange:check,async upload(file){
      const asset=await uploadAsset(file,signal);
      if(asset.kind!=='image')throw Error('请选择图片文件');
      if(!signal.aborted)draft.uploads.set(asset.url,asset);
      return asset;
    }});
    check();
  }
  function named(name){
    const input=add(head,'input','tpl-name');
    input.placeholder='输入模板名称';input.maxLength=60;input.value=name;
    input.setAttribute('aria-label','模板名称');
    return input;
  }
  function acceptName(input,fn){
    const name=input.value.trim();
    if(!name){report('请输入模板名称');input.focus();return;}
    work(()=>fn(name));
  }
  function submitName(input,label,fn){
    const submit=button(footer,label,'tpl-primary tpl-submit',()=>acceptName(input,fn));
    input.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();submit.click();}};
  }
  function store(data,mode){
    reset(mode);
    const input=named(data.name);
    const promptCount=data.nodes.filter(n=>(n.type==='text'||n.h3)&&n.prompt).length;
    const options=add(footer,'div','tpl-options');
    let include;
    if(promptCount&&mode==='save'){
      const label=add(options,'label','');
      include=add(label,'input','tpl-prompts');
      include.type='checkbox';
      label.append('保留所选提示词（'+promptCount+'）');
      include.onchange=paint;
    }
    add(options,'small','',mode==='save'?'仅保存节点、参数、连线和分组。参考图留空，模型在插入时选择。':
      '请核对提示词和分组名。确认后会保存为本机新模板。');
    const version=()=>!include||include.checked?data:{...data,nodes:data.nodes.map(n=>
      n.type==='text'||n.h3?{...n,prompt:''}:n)};
    function paint(){show(version(),mode);}
    button(footer,'取消','',()=>work(()=>refresh()));
    submitName(input,mode==='save'?'保存模板':'确认导入',async name=>{
      const {id}=await request('templates',{...version(),name});
      await refresh(id);
      report(mode==='save'?'已保存。可在其他项目打开画布模板。':'已导入本机模板库',true);
    });
    paint();
  }
  function create(){
    const group=doc.groups.find(g=>g.ids.length===ids.size&&g.ids.every(id=>ids.has(id)));
    store(capture(doc,ids,group?.name.trim().slice(0,60).trim()||'未命名模板',true),'save');
  }
  file.onchange=()=>{
    const chosen=file.files[0];file.value='';
    if(!chosen)return;
    work(async()=>{
      if(chosen.size>1024**2)throw Error('请选择不超过 1 MiB 的 JSON 模板');
      // Check the original bytes, including duplicate keys, before parsing or displaying anything.
      await request('templates/validate',new Blob([chosen],{type:'application/json'}));
      store(JSON.parse(await chosen.text()),'import');
    });
  };
  function exported(data){
    const blob=new Blob([JSON.stringify(data)],{type:'application/json'});
    const url=URL.createObjectURL(blob);
    const link=document.createElement('a');
    link.href=url;link.download='canvas.yukii-template.json';link.click();
    setTimeout(()=>URL.revokeObjectURL(url),30000);
  }
  async function open(id){
    const data=await request('templates/'+id);
    edit(data,id);
  }
  function edit(data,id){
    reset('insert',id);
    const title=add(head,'strong','',data.name);
    title.title=data.name;
    button(head,'重命名','tpl-rename',()=>{
      reset('rename',id);
      const input=named(data.name);
      add(footer,'small','','已插入画布的节点不会改变。');
      button(footer,'取消','',()=>edit(data,id));
      submitName(input,'保存名称',async name=>{
        await request('templates/'+id,{name},'PUT');
        await refresh(id);
      });
      show(data,'save');input.select();
    });
    button(head,'导出','tpl-export',()=>{
      reset('export',id);
      add(head,'strong','','导出 · '+data.name);
      add(footer,'small','','导出原模板，包含下方的提示词和分组名。请在分享前检查文字。');
      button(footer,'取消','',()=>edit(data,id));
      button(footer,'下载 JSON','tpl-primary tpl-download',()=>{exported(data);edit(data,id);});
      show(data,'save');
    });
    button(head,'删除','tpl-delete',()=>{
      reset('delete',id);
      add(head,'strong','','删除 · '+data.name);
      add(footer,'small','','将从本机模板库永久移除，已插入画布的节点不受影响。');
      button(footer,'取消','',()=>edit(data,id));
      button(footer,'确认删除','tpl-confirm-delete',()=>work(async()=>{
        await request('templates/'+id,undefined,'DELETE');
        drafts.delete(id);
        await refresh();
      }));
      show(data,'save');
    });
    add(footer,'small','','输入区的修改仅用于本次插入。按本机默认设置绑定模型，插入后可以更换。');
    button(footer,'插入画布','tpl-primary tpl-insert',()=>{
      if(!current.ready()||screen!=='insert')return;
      try{
        insert(data,current.read());
        done();
      }catch(e){report(e.message);}
    });
    show(data,'insert');
  }
  empty();
  dialog.showModal();
  work(async()=>{
    if(saveSelection){
      try{create();}
      catch(e){report(e.message||'无法保存当前选区');}
    }
    entries=(await request('templates')).templates;
    renderList();
    if(!saveSelection&&entries.length)await open(entries[0].id);
  });
}
