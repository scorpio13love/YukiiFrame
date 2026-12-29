const localImage=/^\/(?:api\/assets\/[a-f0-9]{64}|outputs\/[a-f0-9]{32}(?:\.input)?\.png)$/;
const lengthOf=text=>Array.from(text).length;

function add(host,tag,cls,text){
  const node=document.createElement(tag);
  if(cls)node.className='rw-'+cls;
  if(text!=null)node.textContent=text;
  host.append(node);
  return node;
}
function button(host,cls,text,fn){
  const b=add(host,'button',cls,text);
  b.type='button';
  b.onclick=fn;
  return b;
}
function check(host,cls,text){
  const label=add(host,'label','toggle');
  const input=add(label,'input',cls);
  input.type='checkbox';
  label.append(text);
  return input;
}
function field(host,cls,title,placeholder,tag='input'){
  const box=add(host,'label','field',title);
  const input=add(box,tag,cls);
  Object.assign(input,{autocomplete:'off',spellcheck:false,placeholder});
  return input;
}
function thumbnail(host,{thumbnail},number){
  const box=add(host,'div','thumb');
  add(box,'span',null,'无预览');
  if(!localImage.test(thumbnail))return;
  const show=button(box,'zoom','',()=>{
    const enlarged=host.classList.toggle('rw-enlarged');
    show.ariaPressed=String(enlarged);
    show.title=enlarged?'收起预览':'放大预览';
  });
  show.ariaPressed='false';
  show.title='放大预览';
  const img=add(show,'img',null);
  Object.assign(img,{alt:'第 '+number+' 条的已有图片',loading:'lazy',decoding:'async',draggable:false});
  img.onerror=()=>{host.classList.remove('rw-enlarged');show.remove();};
  img.src=thumbnail;
}
function occurrences(value,query){
  if(!query)return 0;
  let count=0,index=0;
  while((index=value.indexOf(query,index))!==-1){
    count++;
    index+=query.length;
  }
  return count;
}

export function openRewriteDialog({name,rows,analyze,apply,close}){
  const previous=document.activeElement;
  const back=[],forward=[];
  let closed=false,typing=null,pending=null;
  const dialog=add(document.body,'dialog');
  dialog.id='rewriteDialog';
  dialog.setAttribute('aria-labelledby','rw-title');
  const head=add(dialog,'header','head');
  add(head,'h2',null,'批量改稿').id='rw-title';
  const scope=add(head,'span','scope',name||'所选范围');
  scope.title=scope.textContent;
  const undo=button(head,'undo','撤销',()=>travel(back,forward,false));
  undo.title='撤销上次草稿编辑（Ctrl + Z）';
  const redo=button(head,'redo','重做',()=>travel(forward,back,true));
  redo.title='重做草稿编辑（Ctrl + Y）';
  button(head,'close','×',dispose).ariaLabel='关闭批量改稿';
  const main=add(dialog,'div','main');
  const editor=add(main,'section','editor');
  const bar=add(editor,'div','bar');
  const all=check(bar,'all','全选');
  const selected=add(bar,'span','selected');
  add(bar,'span','help','勾选只影响替换和追加');
  const list=add(editor,'ol','list');
  list.ariaLabel='逐条改写提示词';
  const tools=add(main,'section','tools');
  const search=add(tools,'div','section');
  const title=add(search,'div','title');
  add(title,'strong',null,'查找与替换');
  const hits=add(title,'span','hits');
  const find=field(search,'find','查找','纯文本，区分大小写');
  const replace=field(search,'replace','替换为','留空将删除匹配的文字');
  const replaceAll=button(search,'replace-all','替换所选',substitute);
  const appendTools=add(tools,'div','section');
  const style=field(appendTools,'style','共用风格','例如清晨散射光、柔和的水彩质感','textarea');
  const append=button(appendTools,'append','追加到所选',()=>batch(text=>{
    const suffix=style.value.trim();
    return text.trim()?text.trimEnd()+', '+suffix:suffix;
  }));
  const output=add(tools,'div','section');
  const fork=check(output,'fork','另存为镜头组');
  const group=field(output,'name','新镜头组名称','请输入镜头组名称');
  group.defaultValue=name?Array.from(name).slice(0,54).join('')+' · 改稿':'改稿副本';
  const impact=add(output,'div','impact');
  const warning=add(output,'div','warning');
  const footer=add(dialog,'footer','footer');
  const feedback=add(footer,'div','feedback');
  const error=add(feedback,'div','error');
  error.setAttribute('role','alert');
  const summary=add(feedback,'div','summary');
  summary.setAttribute('role','status');
  add(feedback,'div','help','应用所有改动。预检不会自动生成，取消将放弃草稿。');
  const buttons=add(footer,'div','buttons');
  button(buttons,'cancel','取消',dispose);
  const save=button(buttons,'apply','应用改稿',()=>submit(false));
  const review=button(buttons,'review','应用并预检',()=>submit(true));

  function makeRow(row,index){
    const number=index+1;
    const item=add(list,'li','row');
    item.dataset.id=row.id;
    const bar=add(item,'div','row-bar');
    const select=check(bar,'check','提示词 '+String(number).padStart(2,'0'));
    select.checked=true;
    select.onchange=toolsState;
    const changed=add(bar,'span','changed','已改');
    const original=button(bar,'original','原稿',()=>{
      source.hidden=!source.hidden;
      original.ariaExpanded=String(!source.hidden);
      original.textContent=source.hidden?'原稿':'收起';
    });
    original.ariaExpanded='false';
    original.title='对照原提示词';
    const reset=button(bar,'reset','重置',()=>record([{entry,before:entry.value,after:row.prompt}]));
    reset.title='将本条恢复为原稿';
    const body=add(item,'div','content');
    thumbnail(body,row,number);
    const input=add(body,'textarea','prompt');
    Object.assign(input,{value:row.prompt,rows:3,spellcheck:false,placeholder:'填写画面提示词'});
    input.ariaLabel='提示词 '+number;
    const meta=add(item,'div','meta');
    const stats=['原稿关联图片 '+row.images,'视频 '+row.videos,row.versions+' 个版本'];
    if(row.outside)stats.push('范围外 '+row.outside);
    if(row.pinned)stats.push('锁定 '+row.pinned);
    add(meta,'span','counts',stats.join(' · ')).title='原稿关联的生成器和首个结果的版本统计';
    const count=add(meta,'span','count');
    const source=add(item,'div','source',row.prompt||'原稿为空');
    source.hidden=true;
    source.id='rw-original-'+index;
    original.setAttribute('aria-controls',source.id);
    const entry={row,number,item,input,reset,select,count,changed,value:row.prompt,initial:input.value};
    input.oninput=()=>{
      const after=input.value===entry.initial?row.prompt:input.value;
      if(after!==entry.value)record([{entry,before:entry.value,after}],true);
    };
    input.onblur=()=>{typing=null;};
    display(entry);
    return entry;
  }
  const entries=rows.map(makeRow);
  function display(entry){
    const {row,item,input,changed,count,reset,value}=entry;
    const edited=value!==row.prompt,chars=lengthOf(value);
    const invalid=edited&&(!value.trim()||chars>2000);
    item.classList.toggle('rw-edited',edited);
    item.classList.toggle('rw-invalid',invalid);
    input.setAttribute('aria-invalid',String(invalid));
    changed.hidden=reset.disabled=!edited;
    count.textContent=chars+' / 2000';
  }

  // Keep a batch as a single history entry. Coalesce typing in one field
  // until it loses focus, without replacing the focused DOM or its caret.
  function update(delta,after){
    for(const change of delta){
      const {entry}=change;
      entry.value=after?change.after:change.before;
      if(entry.input.value!==entry.value)entry.input.value=entry.value;
      display(entry);
    }
    refresh();
  }
  function record(delta,typed=false){
    if(!delta.length)return;
    if(typed&&typing?.entry===delta[0].entry){
      typing.after=delta[0].after;
      if(typing.after===typing.before){back.pop();typing=null;}
    }else{
      typing=typed?delta[0]:null;
      back.push(delta);
      if(back.length>100)back.shift();
    }
    forward.length=0;
    update(delta,true);
  }
  function travel(from,to,after){
    if(!from.length)return;
    typing=null;
    const delta=from.pop();
    to.push(delta);
    update(delta,after);
  }
  function batch(transform){
    const delta=[];
    for(const entry of entries){
      if(!entry.select.checked)continue;
      const before=entry.value,after=transform(before);
      if(after===before)continue;
      if(after==null||after.length>4000||lengthOf(after)>2000){
        error.textContent='第 '+entry.number+' 条将超过 2000 个字符，本次批量操作未执行。';
        return;
      }
      delta.push({entry,before,after});
    }
    record(delta);
  }
  function substitute(){
    const query=find.value,replacement=replace.value;
    if(!query)return;
    const diff=replacement.length-query.length;
    batch(text=>{
      const count=occurrences(text,query);
      if(!count)return text;
      // Bound the expansion before allocation and treat dollar signs literally.
      if(text.length+count*diff>4000)return null;
      return text.replaceAll(query,()=>replacement);
    });
  }
  function toolsState(){
    let count=0,matches=0;
    for(const entry of entries){
      if(!entry.select.checked)continue;
      count++;
      matches+=occurrences(entry.value,find.value);
    }
    all.disabled=!entries.length;
    all.checked=!!count&&count===entries.length;
    all.indeterminate=!!count&&count!==entries.length;
    selected.textContent='已选 '+count+' / '+entries.length;
    hits.textContent=find.value?'匹配 '+matches+' 处':'';
    replaceAll.disabled=!matches||replace.value===find.value;
    append.disabled=!count||!style.value.trim();
  }
  function edits(){
    return entries.filter(entry=>entry.row.prompt!==entry.value)
      .map(({row,value})=>({id:row.id,prompt:value}));
  }
  function refresh(){
    pending=null;
    undo.disabled=!back.length;
    redo.disabled=!forward.length;
    save.disabled=review.disabled=true;
    group.parentElement.hidden=group.disabled=!fork.checked;
    toolsState();
    const changes=edits();
    error.textContent='';
    summary.textContent='已改 '+changes.length+' / '+entries.length+' 条提示词';
    impact.textContent=warning.textContent='';
    try{
      const plan=analyze(changes,{fork:fork.checked});
      const count=plan.targets.length;
      summary.textContent+=' · 影响 '+count+' 个生成器';
      impact.textContent='图片 '+plan.images+' · 视频 '+plan.videos+' · 范围外 '+plan.outside+' · 锁定 '+plan.pinned;
      const notes=fork.checked?
        ['复制整个选区，保留版本和 '+plan.externalInputs+' 条外部入线。副本没有向组外的输出连线。']:
        [plan.outside?'修改原稿会影响范围外的 '+plan.outside+' 个关联生成器。':'直接修改原稿，保留已有版本。'];
      if(fork.checked&&plan.externalInputs)notes.push('共享的上游节点可能也需要重新生成，请核对预检清单。');
      if(plan.pinned)notes.push('锁定的结果将继续使用原版本。');
      warning.textContent=notes.join(' ');
      if(fork.checked&&(!group.value.trim()||lengthOf(group.value.trim())>60||/[\x00-\x1f\x7f]/.test(group.value.trim())))
        throw Error('新镜头组名称须为 1 至 60 个字符，不能含控制字符。');
      if(!plan.changes.length)return;
      pending=changes;
      save.disabled=false;
      review.disabled=!count;
      review.title=count?'应用后打开运行预检，不会自动生成':'没有关联生成器，可直接应用改稿';
    }catch(e){error.textContent=e?.message||'无法核对改稿范围。';}
  }
  function submit(reviewOnly){
    if(closed||!pending)return;
    try{
      const done=apply(pending,{fork:fork.checked,name:fork.checked?group.value.trim():'',review:reviewOnly});
      if(done===true)dispose();
      else error.textContent='未能应用改稿，请重试。';
    }catch(e){error.textContent=e?.message||'应用改稿失败，请重试。';}
  }
  function dispose(){
    if(closed)return;
    closed=true;
    if(dialog.open)dialog.close();
    dialog.remove();
    if(previous?.isConnected)previous.focus({preventScroll:true});
    close?.();
  }
  all.onchange=()=>{
    for(const entry of entries)entry.select.checked=all.checked;
    toolsState();
  };
  find.oninput=replace.oninput=style.oninput=toolsState;
  fork.onchange=group.oninput=refresh;
  dialog.onkeydown=e=>{
    e.stopPropagation();
    if(e.isComposing||e.altKey||!(e.metaKey||e.ctrlKey))return;
    const key=e.key.toLowerCase();
    if(key==='f'){e.preventDefault();find.focus();find.select();return;}
    if(e.target.matches('input:not([type=checkbox]),textarea:not(.rw-prompt)'))return;
    if(key==='z'||key==='y'){
      e.preventDefault();
      if(key==='y'||e.shiftKey)travel(forward,back,true);
      else travel(back,forward,false);
    }
  };
  dialog.onkeyup=e=>e.stopPropagation();
  dialog.oncancel=e=>{e.preventDefault();dispose();};
  dialog.onclose=dispose;
  refresh();
  dialog.showModal();
  (entries[0]?.input||find).focus({preventScroll:true});
  return {close:dispose,dirty:()=>!closed&&entries.some(entry=>entry.value!==entry.row.prompt)};
}
