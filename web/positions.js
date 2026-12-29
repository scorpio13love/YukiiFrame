globalThis.YukiiPositions=(()=>{
  'use strict';
  function el(parent,tag,cls,text){
    const node=document.createElement(tag);
    if(cls)node.className='ps-'+cls;
    if(text!=null)node.textContent=text;
    parent.append(node);
    return node;
  }
  function button(parent,cls,text,fn){
    const b=el(parent,'button',cls,text);
    b.type='button';
    b.onclick=fn;
    return b;
  }
  function clock(frame,fps){
    const ms=Math.round(frame*1000/fps);
    return String(Math.floor(ms/60000)).padStart(2,'0')+':'+
      String(Math.floor(ms/1000)%60).padStart(2,'0')+'.'+String(ms%1000).padStart(3,'0');
  }
  function parseTime(text){
    const input=text.trim().normalize('NFKC');
    if(/^\d+(?:\.\d+)?$/.test(input))return Number(input);
    const parts=/^(\d+):([0-5]?\d(?:\.\d+)?)$/.exec(input);
    if(!parts)return NaN;
    return Number(parts[1])*60+Number(parts[2]);
  }
  const number=n=>'第 '+(n+1)+' 帧';

  function open({host,frame,frames,fps,entries,automatic,jump,copy,add,rename,remove,toggle,cancel,preview}){
    const nearest=globalThis.YukiiTransitions?.nearest||Math.round;
    let selected=frame,closed=false,revision=0;
    const dialog=el(host||document.body,'dialog');
    dialog.id='positions';
    dialog.setAttribute('aria-labelledby','ps-title');
    const header=el(dialog,'header','header');
    el(header,'strong',null,'剪辑位置').id='ps-title';
    el(header,'span','count',frames+' 帧 · '+fps+' fps');
    button(header,'close','×',()=>cancel()).ariaLabel='关闭剪辑位置';

    const main=el(dialog,'div','main');
    const mount=el(main,'div','preview');
    mount.inert=true;
    const panel=el(main,'div','panel');
    const picker=el(panel,'div','picker');
    const strip=el(picker,'div','strip');
    const home=button(strip,'current','当前 '+number(frame),()=>set(frame));
    home.title='将目标设为当前播放头位置';
    const position=el(strip,'span','selected');
    const rail=el(picker,'div','rail');
    const marks=el(rail,'div','marks');
    marks.setAttribute('aria-hidden','true');
    const range=el(rail,'input','range');
    range.type='range';
    range.min=1;
    range.max=Math.max(1,frames);
    range.step=1;
    range.ariaLabel='选择目标帧';
    range.oninput=()=>set(range.valueAsNumber-1);
    const fields=el(picker,'div','fields');
    const ordinal=el(el(fields,'label',null,'帧号'),'input','frame');
    ordinal.type='number';
    ordinal.inputMode='numeric';
    ordinal.min=1;
    ordinal.max=frames;
    ordinal.step=1;
    const time=el(el(fields,'label',null,'分:秒.毫秒 或 秒数'),'input','time');
    time.autocomplete='off';
    time.spellcheck=false;
    time.title='例如 01:02.500 或 62.5 秒，按最近帧定位';
    const actions=el(fields,'div','actions');
    const go=button(actions,'go','跳转',()=>visit(selected));
    const link=button(actions,'copy','复制本机链接',()=>copyAt(selected));
    const create=el(picker,'div','create');
    const name=el(create,'input','name');
    name.maxLength=40;
    name.placeholder='书签名称，留空使用帧号';
    name.ariaLabel='新书签名称';
    const save=button(create,'add','添加书签',()=>{
      if(change(()=>add(selected,name.value.trim()),'已添加 '+number(selected)+' 的书签')){
        name.value='';
      }
    });
    const feedback=el(panel,'div','feedback');
    const status=el(feedback,'div','status');
    status.setAttribute('role','status');
    const error=el(feedback,'div','error');
    error.setAttribute('role','alert');
    const manual=el(feedback,'input','manual');
    manual.ariaLabel='手动复制本机链接';
    manual.readOnly=true;
    manual.hidden=true;
    manual.onclick=()=>manual.select();
    const heading=el(panel,'div','heading');
    el(heading,'strong',null,'我的书签');
    const count=el(heading,'span','count');
    const list=el(panel,'div','list');
    list.setAttribute('role','group');
    list.setAttribute('aria-label','已保存的书签');
    const footer=el(dialog,'footer','footer');
    const label=el(footer,'label','remember');
    const auto=el(label,'input','auto');
    auto.type='checkbox';
    auto.checked=automatic;
    label.append('自动记住上次剪辑位置');
    el(footer,'span','privacy','书签仅保存在此浏览器，不随项目包迁移。');

    function message(text='',problem=false){
      revision++;
      manual.hidden=true;
      manual.value='';
      status.textContent=problem?'':text;
      error.textContent=problem?text:'';
    }
    function fail(e){
      message(e?.message||'操作失败，请重试',true);
    }
    function visit(i,id){
      if(closed||i==null)return;
      try{
        if(id==null)jump(i);
        else jump(i,id);
      }catch(e){fail(e);}
    }
    async function copyAt(i){
      if(closed||i==null)return;
      message('正在复制…');
      const ticket=revision;
      try{
        await copy(i);
        if(!closed&&ticket===revision)message('已复制'+number(i)+'的本机链接');
      }catch(e){
        if(closed||ticket!==revision)return;
        fail(e);
        if(typeof e?.link==='string'&&e.link){
          manual.value=e.link;
          manual.hidden=false;
          manual.focus();
          manual.select();
        }
      }
    }
    auto.onchange=()=>{
      try{
        automatic=toggle(auto.checked);
        message(automatic?'已开启自动记忆':'已关闭自动记忆');
      }catch(e){fail(e);}
      auto.checked=automatic;
    };
    function controls(){
      go.disabled=link.disabled=selected==null;
      save.disabled=selected==null||entries.length>=32;
      save.title=entries.length>=32?'最多 32 个书签，请先删除一项':'在目标帧添加书签';
    }
    // Public callbacks use zero-based frame indices. Never convert a frame
    // through a rounded time string when the user edited only its number.
    function set(i,source){
      const valid=Number.isInteger(i)&&i>=0&&i<frames;
      selected=valid?i:null;
      if(source!==time)time.value=valid?clock(i,fps):'';
      if(source!==ordinal)ordinal.value=valid?i+1:'';
      for(const field of [time,ordinal]){
        field.setAttribute('aria-invalid',String(!valid&&field===source));
      }
      if(valid){
        preview?.(i);
        range.value=i+1;
        position.textContent='目标 '+number(i)+' · '+clock(i,fps);
        range.setAttribute('aria-valuetext',position.textContent);
        message();
      }else{
        position.textContent='请选择目标位置';
        message(!frames?'暂无可定位的帧':source===time?
          '请输入分:秒或秒数，时间须在 00:00 到 '+clock(frames,fps)+' 之前。':
          '帧号须为 1 至 '+frames+' 的整数。',true);
      }
      for(const row of list.children)row.classList.toggle('ps-match',row.dataset.frame===String(selected));
      controls();
    }
    ordinal.oninput=()=>set(/^\d+$/.test(ordinal.value)?ordinal.valueAsNumber-1:NaN,ordinal);
    time.oninput=()=>{
      const seconds=parseTime(time.value);
      // A time inside the last frame must not seek past the timeline.
      const i=seconds<frames/fps?Math.min(frames-1,nearest(seconds*fps)):NaN;
      set(i,time);
    };
    name.oninput=()=>{if(selected!=null)message();};
    function enter(input,button){
      input.onkeydown=e=>{
        if(e.key==='Enter'&&!e.isComposing&&!e.repeat){
          e.preventDefault();
          button.click();
        }
      };
    }
    enter(ordinal,go);
    enter(time,go);
    enter(name,save);

    function change(action,text){
      try{
        const previous=new Set(entries.map(item=>item.id));
        entries=action();
        draw();
        message(text);
        const added=entries.find(item=>!previous.has(item.id));
        if(added)rows.get(added.id).scrollIntoView({block:'nearest'});
        return true;
      }catch(e){fail(e);return false;}
    }
    const rows=new Map();
    function rowFor(item){
      const row=el(list,'div','row');
      row.dataset.id=item.id;
      row.dataset.frame=item.frame;
      const jumpButton=button(row,'jump','',()=>visit(item.frame,item.id));
      el(jumpButton,'span','label',item.name);
      el(jumpButton,'span','moment',number(item.frame)+' · '+clock(item.frame,fps));
      jumpButton.title='跳转到 '+item.name;
      const tools=el(row,'div','tools');
      button(tools,'link','复制',()=>copyAt(item.frame)).ariaLabel='复制'+number(item.frame)+'的本机链接';
      const edit=button(tools,'rename','改名',()=>{
        jumpButton.hidden=tools.hidden=true;
        const form=el(row,'div','editing');
        const field=el(form,'input','edit');
        field.ariaLabel='修改书签名称';
        field.maxLength=40;
        field.value=item.name;
        const finish=()=>{
          form.remove();
          jumpButton.hidden=tools.hidden=false;
        };
        const done=button(form,'save','保存',()=>{
          if(change(()=>rename(item.id,field.value.trim()),'已修改书签名称')){
            finish();
            rows.get(item.id)?.querySelector('.ps-rename').focus();
          }
        });
        button(form,'discard','取消',()=>{
          finish();
          message();
          edit.focus();
        });
        enter(field,done);
        field.select();
        field.focus();
      });
      button(tools,'remove','删除',()=>{
        const index=entries.findIndex(entry=>entry.id===item.id);
        if(change(()=>remove(item.id),'已删除书签')){
          const next=entries[index]||entries[index-1];
          (rows.get(next?.id)?.querySelector('.ps-jump')||name).focus();
        }
      });
      return row;
    }
    function draw(){
      controls();
      count.textContent=entries.length+' / 32';
      marks.replaceChildren();
      for(const [id,row] of rows){
        if(!entries.some(entry=>entry.id===id)){
          row.remove();
          rows.delete(id);
        }
      }
      list.querySelector('.ps-empty')?.remove();
      if(!entries.length)el(list,'div','empty','还没有书签，可以先标记当前帧。');
      for(const item of entries){
        const marker=el(marks,'span');
        marker.style.left=100*item.frame/Math.max(1,frames-1)+'%';
        const old=rows.get(item.id);
        if(!old||old.querySelector('.ps-label').textContent!==item.name||old.dataset.frame!==String(item.frame)){
          old?.remove();
          rows.set(item.id,rowFor(item));
        }
        const row=rows.get(item.id);
        row.classList.toggle('ps-match',item.frame===selected);
        list.append(row);
      }
    }
    dialog.onkeydown=e=>{
      e.stopPropagation();
      if(e.isComposing||e.ctrlKey||e.metaKey||e.altKey||!e.target.matches('.ps-jump'))return;
      if(e.key==='ArrowUp'||e.key==='ArrowDown'){
        e.preventDefault();
        const links=list.querySelectorAll('.ps-jump:not([hidden])');
        const index=Array.from(links).indexOf(e.target);
        links[index+(e.key==='ArrowUp'?-1:1)]?.focus();
      }
    };
    dialog.onkeyup=e=>e.stopPropagation();
    dialog.oncancel=e=>{e.preventDefault();cancel();};
    function close(){
      if(closed)return;
      closed=true;
      dialog.close();
      dialog.remove();
    }
    range.disabled=frames<2;
    set(frame);
    draw();
    dialog.showModal();
    ordinal.focus();
    ordinal.select();
    return {close,mount};
  }
  return {open};
})();
