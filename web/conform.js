// The timeline owns the compositor, media checks and the edit transaction.
// Previewing a row never changes the set of edits being proposed.
window.YukiiConform=(()=>{
  'use strict';
  const tracks={clips:'画面轨',overlays:'画中画',cutaways:'替换镜头',audio:'音频轨'};
  const kinds={image:'图片',video:'视频',audio:'音频'};
  const paths={
    prev:'M5 5v14M18 5L9 12l9 7Z',next:'M19 5v14M6 5l9 7-9 7Z',
    play:'M6 4l13 8-13 8Z',pause:'M8 5v14M16 5v14'
  };
  const name=item=>item?.name||kinds[item?.kind]||'无可用版本';
  const track=row=>tracks[row.track]+' '+(row.index+1);
  const seconds=n=>Number(n.toFixed(6))+' 秒';
  function clock(t){
    const ms=Math.round(t*1000);
    return String(Math.floor(ms/60000)).padStart(2,'0')+':'+
      String(Math.floor(ms/1000)%60).padStart(2,'0')+'.'+String(ms%1000).padStart(3,'0');
  }
  function el(parent,tag,cls,text){
    const node=document.createElement(tag);
    if(cls)node.className='cf-'+cls;
    if(text!=null)node.textContent=text;
    parent.append(node);
    return node;
  }
  function button(parent,cls,text,action){
    const b=el(parent,'button',cls,text);
    b.type='button';
    b.onclick=action;
    return b;
  }
  function write(node,text){
    if(node.textContent!==text)node.textContent=text;
  }
  function issue(row){
    if(row.issue)return row.issue;
    if(!row.to)return '未找到画布版本';
    if(row.from.kind!==row.to.kind)return '素材类型不匹配';
    return '';
  }
  function safe(row){
    return !issue(row)&&!row.rewired&&!row.disabled&&!row.outside;
  }

  function open({host=document.getElementById('timeline'),rows,screen,fps,frameCount,preview,transport,apply,cancel,locate,branchName}){
    const total=frameCount??Math.max(0,...rows.map(r=>r.end));
    const branching=typeof branchName==='string';
    const headingText=branching?'切换镜头组':'同步画布版本';
    const previous=document.activeElement;
    const dialog=el(host,'dialog');
    dialog.id='conform';
    dialog.setAttribute('aria-labelledby','cf-title');
    const header=el(dialog,'header','header');
    el(header,'strong',null,headingText).id='cf-title';
    el(header,'span','count',rows.length+' 处');
    if(branching){
      dialog.classList.add('cf-branch');
      const group=el(header,'span','destination','目标组');
      const label=el(group,'bdi','branch-name',branchName||'未命名组');
      label.title=label.textContent;
      group.id='cf-destination';
    }
    el(header,'span','keys','↑ ↓ 选片段　　← → 逐帧　　空格 播放 / 暂停');
    button(header,'close','×',()=>cancel()).ariaLabel='关闭'+headingText;
    if(branching){
      el(header,'span','branch-note','勾选的片段将使用目标组的当前版本，后续关联该组的结果节点。原组、剪辑时间和已导出成片不变。').id='cf-branch-note';
      dialog.setAttribute('aria-describedby','cf-destination cf-branch-note');
    }
    const body=el(dialog,'div','body');
    const player=el(body,'section','player');
    const heading=el(player,'div','heading');
    const tag=el(heading,'span','track');
    const title=el(heading,'strong','title');
    title.dir='auto';
    const pair=el(heading,'div','pair');
    pair.setAttribute('role','group');
    pair.ariaLabel='预览范围';
    const before=button(pair,'original','原版',()=>show(index,true));
    before.title='预览当前时间线';
    const after=button(pair,'new','新版',()=>show(index,false));
    after.title=branching?'仅预览此处换用目标组当前版本后的效果':'仅预览此处换用画布版本后的效果';
    const batch=button(pair,'batch','整片',()=>show(index,false,true));
    batch.title='预览全部已勾选更新共同生效后的完整成片';
    const mount=el(player,'div','mount');
    mount.append(screen);
    const cover=el(mount,'div','cover');
    cover.setAttribute('role','status');
    const controls=el(player,'div','controls');
    const playback=el(controls,'div','playback');
    function command(key,label){
      const b=button(playback,key,'',()=>transport(key));
      b.title=b.ariaLabel=label;
      const ns='http://www.w3.org/2000/svg';
      const svg=document.createElementNS(ns,'svg');
      svg.setAttribute('aria-hidden','true');
      svg.setAttribute('viewBox','0 0 24 24');
      const path=document.createElementNS(ns,'path');
      path.setAttribute('d',paths[key]);
      svg.append(path);
      b.append(svg);
      return b;
    }
    const prev=command('prev','上一帧');
    const play=command('play','播放');
    const next=command('next','下一帧');
    const seek=el(controls,'input','seek');
    seek.type='range';
    seek.step='1';
    seek.ariaLabel='按时间线帧号定位';
    seek.oninput=()=>transport('seek',Number(seek.value));
    const position=el(controls,'div','position');
    const time=el(position,'span','time');
    const counter=el(position,'span','frame');
    const duration=el(controls,'span','duration');
    const find=button(controls,'locate',branching?'定位目标':'定位来源',async()=>{
      const row=rows[index];
      try{await locate(row);}
      catch(e){
        if(closed||row!==rows[index])return;
        actionError=e?.message||(branching?'无法定位目标节点':'无法定位来源');
        notify();
      }
    });
    find.title=branching?'关闭对照，定位到目标组的结果节点':'关闭对照，定位到画布上的来源节点';
    const details=el(player,'div','details');
    const detail=el(details,'span','detail');
    const flag=el(details,'span','flag');

    const right=el(body,'section','changes');
    const scope=el(right,'div','scope');
    el(scope,'strong',null,branching?'切换范围':'同步范围');
    const all=button(scope,'all','全选安全项',()=>select(true));
    all.title='勾选全部可安全更新的片段，保留手动勾选';
    const clear=button(scope,'clear','清空',()=>select(false));
    const list=el(right,'div','list');
    list.setAttribute('role','group');
    list.ariaLabel=branching?'选择要切换到目标组的片段':'按片段选择要同步的版本';
    const fragment=document.createDocumentFragment();
    const cards=rows.map((row,i)=>{
      const root=el(fragment,'div','row');
      root.dataset.track=row.track;
      root.dataset.key=row.key;
      const same=branching&&row.sameTake;
      const problem=issue(row),automatic=!same&&safe(row);
      if(same)root.classList.add('cf-same-take');
      const label=el(root,'label','label');
      const check=el(label,'input','check');
      check.type='checkbox';
      check.disabled=!!problem;
      check.checked=automatic;
      check.ariaLabel=(branching?'切换':'同步')+track(row)+' · '+name(row.from);
      label.title=problem||(automatic?(branching?'切换此处':'同步此处'):'此处需手动勾选');
      check.onchange=selection;
      const view=button(root,'preview','',()=>show(i,!!problem));
      const meta=el(view,'span','meta');
      el(meta,'span','track',track(row));
      el(meta,'span','at',clock(row.at));
      el(meta,'span','length',seconds(row.duration));
      function version(cls,text,item){
        const line=el(view,'span',cls);
        el(line,'span',null,text);
        const value=el(line,'strong',null,name(item));
        value.dir='auto';
        value.title=value.textContent;
      }
      version('from','原版',row.from);
      version('to','新版',row.to);
      const manual=same?'同一版本 · 仅切换来源 · 手动勾选':
        row.rewired&&(branching?'目标组未找到原片历史 · 手动勾选':'来源改连 · 手动勾选');
      const tags=[
        problem||manual,row.disabled&&'已停用',
        row.outside&&'超出主画面',row.end<=row.first&&'不足一帧',row.muted&&'静音'
      ].filter(Boolean).join(' · ');
      if(tags)el(view,'span',problem?'issue':'warning',tags);
      if(problem)root.classList.add('cf-blocked');
      check.tabIndex=view.tabIndex=-1;
      view.setAttribute('aria-pressed','false');
      return {row,root,check,view,automatic,tags};
    });
    list.append(fragment);
    if(!cards.length)el(list,'div','empty',branching?'当前时间线没有对应的片段':'当前时间线没有需要同步的片段');

    const footer=el(dialog,'footer','footer');
    const info=el(footer,'div','info');
    const summary=el(info,'strong','summary');
    summary.setAttribute('role','status');
    el(info,'span','note','原版和新版对照当前片段，整片预览所有勾选的更新。');
    const warning=el(footer,'div','alert');
    const errorText=el(warning,'span','error');
    errorText.setAttribute('role','alert');
    const retry=button(warning,'retry','重试预览',()=>show(index,originalOnly,whole));
    const actions=el(footer,'div','actions');
    button(actions,'cancel','取消',()=>cancel());
    const confirm=button(actions,'apply','',commit);
    let index=-1,originalOnly=false,whole=false,closed=false,loading=false,applying=false;
    let attempt=0,previewError='',actionError='',keys=[];
    const eligible=cards.filter(card=>card.automatic).length;

    function notify(){
      warning.hidden=!(actionError||previewError);
      info.hidden=!warning.hidden;
      write(errorText,actionError||previewError);
      retry.hidden=!!actionError||!previewError||applying;
      confirm.disabled=applying||loading||!keys.length;
      write(confirm,applying?'正在检查…':'应用 '+keys.length+' 处');
    }
    function selection(){
      actionError='';
      keys=cards.filter(c=>c.check.checked&&!c.check.disabled).map(c=>c.row.key);
      write(summary,'已勾选 '+keys.length+' 处 · 安全项 '+eligible+' 处');
      all.disabled=!eligible;
      batch.disabled=clear.disabled=!keys.length;
      if(whole)show(index,!keys.length,!!keys.length);
      notify();
    }
    function select(value){
      for(const card of cards)if(!value||card.automatic)card.check.checked=value;
      selection();
    }
    function frame(t,playing){
      if(closed)return;
      const i=Math.max(0,Math.floor((t+.5e-6)*fps));
      write(time,clock(t));
      write(counter,'第 '+(i+1)+' 帧');
      if(seek.valueAsNumber!==i)seek.value=i;
      if(seek.getAttribute('aria-valuetext')!==counter.textContent)seek.setAttribute('aria-valuetext',counter.textContent);
      if(play.getAttribute('aria-pressed')!==String(playing)){
        play.setAttribute('aria-pressed',String(playing));
        play.title=play.ariaLabel=playing?'暂停':'播放';
        play.querySelector('path').setAttribute('d',paths[playing?'pause':'play']);
      }
    }
    function access(){
      const row=rows[index],blocked=!row||loading||!!previewError;
      const noRange=!total||(!whole&&row&&(row.outside||Math.min(total,row.end)<=row.first));
      mount.inert=blocked||!!noRange;
      cover.hidden=!blocked;
      write(cover,!row?(branching?'暂无可切换片段':'暂无待同步片段'):loading?'正在准备预览…':previewError?'此处暂时无法预览':'');
      prev.disabled=play.disabled=next.disabled=blocked||!!noRange;
      seek.disabled=play.disabled||seek.min===seek.max;
      before.disabled=!row;
      after.disabled=!row||!!issue(row);
      find.disabled=whole||!locate||!(branching?row?.targetNodeId:row?.originNodeId);
      notify();
    }
    // Only scroll the list on orientation changes, not the whole dialog
    // or the timeline behind it.
    function reveal(){
      const card=cards[index]?.root;
      if(!card)return;
      const bounds=list.getBoundingClientRect(),box=card.getBoundingClientRect();
      if(box.top<bounds.top)list.scrollTop+=box.top-bounds.top;
      else if(box.bottom>bounds.bottom)list.scrollTop+=box.bottom-bounds.bottom;
    }
    const resize=new ResizeObserver(reveal);
    function error(message){
      if(closed||applying)return;
      previewError=message||'预览中断，请检查素材后重试。';
      loading=false;
      access();
    }
    async function show(i,original,full=false){
      if(closed||applying||!cards[i])return;
      const previewNumber=++attempt;
      const old=cards[index];
      if(old){
        old.view.setAttribute('aria-pressed','false');
        old.view.tabIndex=old.check.tabIndex=-1;
      }
      index=i;
      originalOnly=original;
      whole=full;
      const {row,view,check,tags}=cards[i];
      view.tabIndex=check.tabIndex=0;
      view.setAttribute('aria-pressed',String(!whole));
      before.setAttribute('aria-pressed',String(original));
      after.setAttribute('aria-pressed',String(!original&&!whole));
      batch.setAttribute('aria-pressed',String(whole));
      tag.textContent=whole?'整片':track(row);
      tag.dataset.track=whole?'all':row.track;
      title.textContent=title.title=whole?'预览 '+keys.length+' 处更新':name(original?row.from:row.to);
      duration.textContent=seconds(whole?total/fps:row.duration)+' · '+fps+' fps';
      detail.textContent=whole?'已勾选 '+keys.length+' 处 · 共 '+total+' 帧 · '+clock(total/fps):
        [clock(row.at)+' 起',row.start>0&&'源入点 '+seconds(row.start),
        row.speed&&row.speed!==1&&row.speed+'×',row.required>0&&'新素材至少 '+seconds(row.required)]
        .filter(Boolean).join(' · ');
      flag.textContent=whole?'':row.disabled||row.outside||row.end<=row.first?
        tags+'，当前剪辑中可能看不到或听不到效果。':tags;
      const first=whole?0:row.first;
      seek.min=first;
      seek.max=Math.max(first,(whole?total:Math.min(row.end,total))-1);
      previewError=actionError='';
      loading=true;
      frame(first/fps,false);
      access();
      try{
        if(whole)await preview(row,false,[...keys]);
        else await preview(row,original);
      }catch(e){
        if(!closed&&attempt===previewNumber)previewError=e?.message||'无法预览，请重试。';
      }finally{
        if(!closed&&attempt===previewNumber){
          loading=false;
          access();
        }
      }
    }
    async function commit(){
      if(closed||applying||loading||!keys.length)return;
      applying=body.inert=true;
      actionError='';
      notify();
      try{
        await apply([...keys]);
      }catch(e){
        if(!closed)actionError=e?.message||'无法同步所选片段，请重试。';
      }finally{
        if(!closed){
          applying=body.inert=false;
          notify();
        }
      }
    }
    dialog.onkeydown=e=>{
      e.stopPropagation();
      if(e.isComposing||e.defaultPrevented||e.ctrlKey||e.altKey||e.metaKey||applying)return;
      if(e.key==='ArrowUp'||e.key==='ArrowDown'){
        e.preventDefault();
        const i=index+(e.key==='ArrowDown'?1:-1);
        if(!cards[i])return;
        cards[i].view.click();
        cards[i].view.focus({preventScroll:true});
        reveal();
      }else if(e.key==='ArrowLeft'||e.key==='ArrowRight'){
        e.preventDefault();
        (e.key==='ArrowLeft'?prev:next).click();
      }else if(e.key===' '&&!e.target.matches('.cf-check')){
        e.preventDefault();
        if(!e.repeat)play.click();
      }
    };
    dialog.onkeyup=e=>e.stopPropagation();
    dialog.oncancel=e=>{e.preventDefault();cancel();};
    function close(){
      if(closed)return;
      closed=true;
      resize.disconnect();
      dialog.close();
      dialog.remove();
      if(previous?.isConnected)previous.focus({preventScroll:true});
    }
    selection();
    access();
    dialog.showModal();
    resize.observe(list);
    const first=cards.find(c=>c.automatic)||cards.find(c=>!c.check.disabled)||cards[0];
    if(first)queueMicrotask(()=>{
      if(closed||index>=0)return;
      first.view.click();
      first.view.focus({preventScroll:true});
      reveal();
    });
    return {close,error,frame};
  }
  return {open};
})();
