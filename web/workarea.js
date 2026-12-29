// UI frame numbers are one-based and inclusive. The store and renderer use
// [first, end), so the displayed last frame is exactly the stored end.
window.YukiiWorkArea=(()=>{
  'use strict';
  const clamp=(n,min,max)=>Math.min(max,Math.max(min,n));
  const equal=(a,b)=>a?.first===b?.first&&a?.end===b?.end;
  const paths={
    rangePlay:'M4 10V8a4 4 0 0 1 4-4h10l-3-3m3 3-3 3M20 14v2a4 4 0 0 1-4 4H6l3 3m-3-3 3-3M10 9l5 3-5 3Z',
    rangeClear:'M6 6l12 12M18 6 6 18',
    rangeExport:'M8 4H4v16h4M16 4h4v16h-4M12 3v12m-3-3 3 3 3-3',
    rangeFrame:'M3 6h5l2-3h4l2 3h5v14H3ZM16 13a4 4 0 1 1-8 0 4 4 0 0 1 8 0'
  };
  function add(parent,tag,cls,text){
    const el=document.createElement(tag);
    if(cls)el.className=cls;
    if(text!=null)el.textContent=text;
    parent.append(el);
    return el;
  }
  function button(parent,name,text,title,fn){
    const b=add(parent,'button');
    b.type='button';
    b.dataset.action=name;
    b.title=b.ariaLabel=title;
    b.onclick=fn;
    if(paths[name]){
      const ns='http://www.w3.org/2000/svg';
      const svg=document.createElementNS(ns,'svg'),path=document.createElementNS(ns,'path');
      svg.setAttribute('aria-hidden','true');
      svg.setAttribute('viewBox','0 0 24 24');
      path.setAttribute('d',paths[name]);
      svg.append(path);b.append(svg);
    }
    if(text)add(b,'span','tl-range-label',text);
    return b;
  }

  function create({host,toolbar,strip,scroller,notify,commit,seek,play,exportArea,frame}){
    let area=null,frames=0,index=0,fps=1,scale=1,looping=false,locked=false,drag,editor;
    const px=n=>n*scale/fps;
    const bounds=a=>(a.first+1)+' – '+a.end;
    const duration=a=>(a.end-a.first)+' 帧 · '+Number(((a.end-a.first)/fps).toFixed(3))+' 秒';
    const describe=a=>'第 '+bounds(a)+' 帧 · '+duration(a);
    toolbar.setAttribute('role','group');
    toolbar.setAttribute('aria-label','帧区间与成片取帧');
    const entry=button(toolbar,'rangeIn','I','标记入点 (I)',()=>mark(true));
    const exit=button(toolbar,'rangeOut','O','标记出点，包含当前帧 (O)',()=>mark(false));
    entry.setAttribute('aria-keyshortcuts','I');
    exit.setAttribute('aria-keyshortcuts','O');
    const edit=button(toolbar,'rangeEdit','','精确设置帧区间',open);
    edit.setAttribute('aria-haspopup','dialog');
    const title=add(edit,'span','tl-range-title');
    const amount=add(edit,'span','tl-range-duration');
    const loop=button(toolbar,'rangePlay','循环','循环播放区间',()=>play());
    const remove=button(toolbar,'rangeClear','','清除区间',()=>commit(null));
    const output=button(toolbar,'rangeExport','导出区间','导出区间 MP4',()=>exportArea());
    const still=button(toolbar,'rangeFrame','取帧','提取当前成片帧 PNG',()=>frame());

    const lane=add(strip,'div','tl-workarea');
    const guides=add(lane,'div','tl-range-guides');
    const bar=add(lane,'div','tl-range-bar');
    const grip=add(bar,'div','tl-range-grip');
    const text=add(grip,'span','tl-range-text');
    const handles=['left','right'].map(side=>{
      const el=add(grip,'span','tl-range-handle');
      el.dataset.side=side;
      el.title=(side==='left'?'入点':'出点')+' · 单击定位，拖动调整';
      return el;
    });
    const tip=add(lane,'output','tl-range-tip');
    lane.hidden=tip.hidden=true;
    grip.title='拖动平移区间，单击定位';

    function paint(value){
      lane.hidden=!value;
      title.textContent=value?bounds(value):'帧区间';
      amount.hidden=!value;
      amount.textContent=value?duration(value):'';
      edit.title=edit.ariaLabel=value?describe(value)+' · 精确调整':'设置帧区间 · I 标记入点，O 标记出点';
      edit.classList.toggle('tl-range-set',!!value);
      if(!value)return;
      const left=px(value.first),width=px(value.end-value.first);
      bar.dataset.first=value.first;
      bar.dataset.end=value.end;
      guides.style.left=bar.style.left=left+'px';
      guides.style.width=bar.style.width=width+'px';
      // Keep the true boundaries on the strip even when one frame takes up
      // less than a pixel. Only the draggable hit area needs a minimum size.
      grip.style.left=width<36?Math.max(-left,(width-36)/2)+'px':'0';
      grip.classList.toggle('tl-range-tiny',width<36);
      text.textContent=width>195?describe(value):width>104?bounds(value)+' 帧':'';
      handles[0].title='入点 · 第 '+(value.first+1)+' 帧 · 拖动调整';
      handles[1].title='出点 · 第 '+value.end+' 帧 · 拖动调整';
    }
    function controls(){
      entry.disabled=exit.disabled=edit.disabled=!frames;
      remove.disabled=!area;
      loop.disabled=!area&&!looping;
      loop.setAttribute('aria-pressed',String(looping));
      loop.title=loop.ariaLabel=looping?'停止循环':'循环播放区间';
      loop.lastElementChild.textContent=looping?'停止':'循环';
      output.disabled=!area||locked;
      still.disabled=!frames||locked;
      editor?.refresh();
    }
    function draw(state){
      if(drag&&(!equal(area,state.area)||frames!==state.frames||fps!==state.fps||scale!==state.scale))cancel();
      if(editor&&(!equal(area,state.area)||frames!==state.frames||fps!==state.fps))editor.close();
      ({area,frames,index,fps,scale}=state);
      paint(drag?.draft||area);
      controls();
    }
    function update(i,active){
      index=i;
      if(looping!==active){
        looping=active;
        controls();
      }
      editor?.cursor();
    }
    function busy(exporting,capturing){
      locked=exporting||capturing;
      controls();
    }
    function marked(first,range){
      const i=clamp(index,0,frames-1);
      return first?{first:i,end:range?.end>i?range.end:frames}:
        {first:range?.first<=i?range.first:0,end:i+1};
    }
    function mark(first){
      if(!frames||drag)return;
      const next=marked(first,area);
      if(!equal(next,area))commit(next,first?next.first:next.end-1);
    }
    function key(e){
      if(editor||!frames||e.isComposing||e.ctrlKey||e.altKey||e.metaKey)return false;
      const k=e.key.toLowerCase();
      if(k!=='i'&&k!=='o')return false;
      if(!e.repeat)mark(k==='i');
      return true;
    }

    function open(){
      if(editor||!frames)return;
      const dialog=add(host,'dialog','tl-range-editor');
      dialog.setAttribute('aria-label','精确设置帧区间');
      dialog.onkeydown=e=>e.stopPropagation();
      dialog.oncancel=e=>{e.preventDefault();close();};
      const heading=add(dialog,'div','tl-range-heading');
      add(heading,'strong',null,'帧区间');
      const now=add(heading,'span');
      button(heading,'rangeClose','×','关闭帧区间',close);
      const form=add(dialog,'form','tl-range-form');
      function field(first){
        const cell=add(form,'div');
        const label=add(cell,'label',null,first?'入点帧':'出点帧（包含）');
        const input=add(label,'input',first?'tl-range-first':'tl-range-last');
        input.type='number';input.min=1;input.max=frames;input.step=1;input.required=true;
        input.value=first?(area?.first??0)+1:area?.end??frames;
        input.oninput=refresh;
        const actions=add(cell,'div','tl-range-small');
        button(actions,first?'rangeSetIn':'rangeSetOut','用当前帧','用当前帧作为'+(first?'入点':'出点'),()=>{
          const range=marked(first,value());
          start.value=range.first+1;end.value=range.end;
          refresh();
        });
        button(actions,first?'rangeGoIn':'rangeGoOut','定位','定位到'+(first?'入点':'出点'),()=>{
          if(!input.reportValidity())return;
          seek(input.valueAsNumber-1);
        });
        return input;
      }
      const start=field(true),end=field(false);
      const info=add(form,'output','tl-range-info');
      const apply=button(form,'rangeApply','应用区间','应用帧区间',null);
      apply.type='submit';
      form.onsubmit=e=>{
        e.preventDefault();
        const next=value();
        if(!next)return;
        close();
        if(!equal(next,area))commit(next,next.first);
      };
      const shortcuts=add(dialog,'div','tl-range-shortcuts');
      function run(control){
        close();control.click();
      }
      const playButton=button(shortcuts,'rangeToggle','循环区间','循环播放区间',()=>run(loop));
      const clearButton=button(shortcuts,'rangeReset','清除','清除区间',()=>run(remove));
      const exportButton=button(shortcuts,'rangeRender','导出区间','导出区间 MP4',()=>run(output));
      const capture=button(shortcuts,'rangeStill','成片取帧','提取当前成片帧 PNG',()=>run(still));
      function value(){
        const first=start.valueAsNumber-1,last=end.valueAsNumber;
        if(Number.isInteger(first)&&Number.isInteger(last)&&first>=0&&last<=frames&&last>first)
          return {first,end:last};
      }
      function refresh(){
        const next=value(),changed=!equal(next,area);
        apply.disabled=!next;
        info.textContent=next?duration(next):'请输入有效帧号，出点不能早于入点';
        info.classList.toggle('tl-range-invalid',!next);
        playButton.disabled=!looping&&(loop.disabled||changed);
        playButton.textContent=looping?'停止循环':'循环区间';
        playButton.title=playButton.ariaLabel=looping?'停止循环':'循环播放已应用的区间';
        clearButton.disabled=remove.disabled;
        exportButton.disabled=output.disabled||changed;
        capture.disabled=still.disabled;
      }
      function cursor(){
        now.textContent='当前 '+(index+1)+' / '+frames+' 帧 · '+fps+' fps';
      }
      function close(){
        editor=null;
        dialog.close();dialog.remove();
      }
      editor={refresh,cursor,close};
      refresh();cursor();
      dialog.showModal();
      start.select();
    }

    // Derive every drag preview from the initial frame pair, not accumulated
    // mouse deltas. Seeking and the single history edit happen on release.
    function move(clientX){
      const d=drag;
      const delta=Math.round((clientX-d.x+scroller.scrollLeft-d.scroll)*fps/scale);
      const {first,end}=area;
      let draft;
      if(d.side==='left')draft={first:clamp(first+delta,0,end-1),end};
      else if(d.side==='right')draft={first,end:clamp(end+delta,first+1,frames)};
      else{
        const offset=clamp(delta,-first,frames-end);
        draft={first:first+offset,end:end+offset};
      }
      if(!equal(d.draft,draft)){
        d.draft=draft;
        paint(draft);
        tip.textContent=describe(draft);
        tip.hidden=false;
      }
      tip.style.left=clamp(clientX-tip.offsetWidth/2,4,innerWidth-tip.offsetWidth-4)+'px';
    }
    function scroll(){
      if(!drag)return;
      const {left,right}=scroller.getBoundingClientRect();
      const delta=drag.clientX<left?drag.clientX-left:drag.clientX>right?drag.clientX-right:0;
      const previous=scroller.scrollLeft;
      scroller.scrollLeft+=clamp(delta,-18,18);
      if(scroller.scrollLeft!==previous){
        move(drag.clientX);
        drag.raf=requestAnimationFrame(scroll);
      }
    }
    function finish(){
      const d=drag;
      drag=null;
      cancelAnimationFrame(d.raf);
      window.removeEventListener('keydown',escape,true);
      window.removeEventListener('blur',cancel);
      if(grip.hasPointerCapture(d.pointer))grip.releasePointerCapture(d.pointer);
      tip.hidden=true;
      paint(area);
      return d;
    }
    function cancel(){
      if(drag)finish();
    }
    function escape(e){
      if(e.key!=='Escape')return;
      e.preventDefault();e.stopPropagation();cancel();
    }
    grip.onpointerdown=e=>{
      if(!area||drag||e.button!==0)return;
      e.preventDefault();e.stopPropagation();
      scroller.focus({preventScroll:true});
      drag={pointer:e.pointerId,x:e.clientX,side:e.target.dataset.side,
        scroll:scroller.scrollLeft,draft:area};
      tip.style.top=Math.max(4,grip.getBoundingClientRect().top-32)+'px';
      grip.setPointerCapture(e.pointerId);
      window.addEventListener('keydown',escape,true);
      window.addEventListener('blur',cancel);
    };
    grip.onpointermove=e=>{
      if(drag?.pointer!==e.pointerId)return;
      if(!drag.moved&&Math.abs(e.clientX-drag.x)<1)return;
      drag.moved=true;
      drag.clientX=e.clientX;
      move(e.clientX);
      cancelAnimationFrame(drag.raf);
      drag.raf=requestAnimationFrame(scroll);
    };
    grip.onpointerup=e=>{
      if(drag?.pointer!==e.pointerId)return;
      if(drag.moved)move(e.clientX);
      const {draft,side,moved}=finish();
      if(!moved){
        const point=Math.floor((e.clientX-strip.getBoundingClientRect().left)*fps/scale);
        seek(side==='left'?area.first:side==='right'?area.end-1:clamp(point,area.first,area.end-1));
      }else if(!equal(draft,area)){
        const offset=index>=area.first&&index<area.end?index-area.first:0;
        commit(draft,side==='right'?draft.end-1:side==='left'?draft.first:draft.first+offset);
      }
    };
    grip.onlostpointercapture=grip.onpointercancel=e=>{
      if(drag?.pointer===e.pointerId)cancel();
    };
    function clear(){
      cancel();
      editor?.close();
    }
    paint(null);controls();
    return {draw,update,busy,key,clear};
  }
  return {create};
})();
