// The timeline owns the edit. This dialog only previews the planner's copy.
globalThis.YukiiRetime=(()=>{
  'use strict';
  const localImage=/^\/(?:api\/assets\/[a-f0-9]{64}|outputs\/[a-f0-9]{32}(?:\.input)?\.png)$/;
  const ms=seconds=>Math.round(seconds*1000);
  const pad=n=>String(n).padStart(2,'0');
  const clock=t=>pad(Math.floor(t/60000))+':'+pad(Math.floor(t/1000)%60)+'.'+String(t%1000).padStart(3,'0');
  const period=cue=>clock(ms(cue.start))+' – '+clock(ms(cue.end));
  const speedText=(value=1)=>Number.isFinite(value)?Number(value.toFixed(6))+'×':'无效倍速';
  function el(parent,tag,cls,text){
    const node=document.createElement(tag);
    if(cls)node.className='rt-'+cls;
    if(text!=null)node.textContent=text;
    parent.append(node);
    return node;
  }
  function button(parent,cls,text,click){
    const node=el(parent,'button',cls,text);
    node.type='button';
    node.onclick=click;
    return node;
  }
  function field(parent,cls,label,tag='input'){
    const box=el(parent,'label','field',label);
    const control=el(box,tag,cls);
    if(tag==='input')Object.assign(control,{type:'number',min:0,max:600000,step:1,required:true});
    return control;
  }
  function open({sequence,cursor,active,apply,watch,onClose}){
    const {clips=[],captions=[],fps}=sequence;
    const {measure:measureClips,midpoint,names}=globalThis.YukiiTransitions;
    const measure=items=>measureClips(items,fps);
    const cutFrame=(spans,i)=>clips[i].transition?Math.round(midpoint(spans,i,fps)*fps):spans[i].first;
    const film=measure(clips),lastIndex=captions.length-1;
    // A caption starts on ceil(t * fps). Rounding a frame start up to
    // the next millisecond can move the caption to the following frame.
    const frameMs=frame=>Math.floor(frame*1000/fps);
    const cursorMs=frameMs(Math.max(0,Math.floor((cursor+.5e-6)*fps)));
    const filmMs=frameMs(film.frames);
    const previous=document.activeElement;
    let closed=false,rows=[],pending=null;
    const dialog=el(document.body,'dialog');
    dialog.id='retime';
    dialog.setAttribute('aria-labelledby','rt-title');
    const header=el(dialog,'header','header');
    el(header,'h2',null,'字幕校时').id='rt-title';
    el(header,'span','info',captions.length+' 句 · '+fps+' fps');
    button(header,'close','×',close).ariaLabel='关闭字幕校时';
    const main=el(dialog,'div','main');
    const tools=el(main,'div','tools');
    const selection=el(tools,'div','bar');
    el(selection,'strong',null,'校时范围');
    button(selection,'all','全部',()=>select(0,lastIndex));
    const current=button(selection,'active','当前句',()=>select(active,active));
    current.disabled=!Number.isInteger(active)||!captions[active];
    current.title=current.disabled?'当前没有选中的字幕':'只调整第 '+(active+1)+' 句';
    const range=el(tools,'div','pair');
    const first=field(range,'first','首句','select'),last=field(range,'last','末句','select');
    captions.forEach((cue,i)=>{
      const text=pad(i+1)+' · '+cue.text.replace(/\s+/g,' ');
      first.add(new Option(text,i));
      last.add(new Option(text,i));
    });
    const timing=el(tools,'div','section');
    const timingBar=el(timing,'div','bar');
    el(timingBar,'strong',null,'调整时间');
    button(timingBar,'reset','重置时间',reset);
    const offset=el(timing,'div','offset');
    const shift=field(offset,'shift','整体平移（毫秒）');
    shift.min=-600000;
    shift.required=false;
    shift.placeholder='等比校时中';
    shift.title='相对原时码平移，负数提前，正数延后';
    button(offset,'earlier','−100',()=>slide(-100)).ariaLabel='提前 100 毫秒';
    button(offset,'later','+100',()=>slide(100)).ariaLabel='延后 100 毫秒';
    const bounds=el(timing,'div','pair');
    const start=field(bounds,'start','首句开始（毫秒）');
    const end=field(bounds,'end','末句结束（毫秒）');
    const quick=el(timing,'div','pair');
    const toStart=button(quick,'start-cursor','用播放头',()=>set(start,cursorMs));
    const endQuick=el(quick,'div','quick');
    const toEnd=button(endQuick,'end-cursor','用播放头',()=>set(end,cursorMs));
    const toFilm=button(endQuick,'end-film','片尾',()=>set(end,filmMs));
    toStart.disabled=toEnd.disabled=!Number.isFinite(cursor);
    toFilm.disabled=!film.frames;
    for(const [btn,name] of [[toStart,'首句开始'],[toEnd,'末句结束']]){
      btn.ariaLabel='将'+name+'设为播放头位置';
      if(!btn.disabled)btn.title=btn.ariaLabel+' '+clock(cursorMs);
    }
    toFilm.title=toFilm.disabled?'暂无主轨画面':'用主轨片尾 '+clock(filmMs);
    el(timing,'p','help','正数延后，负数提前。改起止点可等比校时。');
    const shots=el(tools,'div','section');
    const toggle=el(shots,'label','toggle');
    const fit=el(toggle,'input','fit');
    fit.type='checkbox';
    toggle.append('同步主轨镜头');
    const clip=field(shots,'clip','起始镜头','select');
    fit.disabled=!clips.length;
    const clipName=i=>'镜头 '+pad(i+1)+(clips[i]?.name?' · '+clips[i].name:'');
    clips.forEach((c,i)=>{
      clip.add(new Option((c.kind==='video'?'视频 · ':'图片 · ')+clipName(i),i));
    });
    const motionLabel=el(shots,'label','toggle');
    const motion=el(motionLabel,'input','motion');
    motion.type='checkbox';
    motionLabel.append('允许视频变速与转场对齐');
    const guide=el(shots,'p','help');
    guide.id='rt-guide';
    motion.setAttribute('aria-describedby',guide.id);
    const preview=el(main,'section','preview');
    const bar=el(preview,'div','bar');
    el(bar,'strong',null,'时码对照');
    const summary=el(bar,'span','summary');
    const list=el(preview,'ol','list');
    list.tabIndex=0;
    list.ariaLabel='校时前后对照';
    const note=el(preview,'p','note');
    const footer=el(dialog,'footer','footer');
    const feedback=el(footer,'div','feedback');
    const error=el(feedback,'div','error');
    error.setAttribute('role','alert');
    const status=el(feedback,'div','status');
    status.setAttribute('role','status');
    button(footer,'inspect','看对照',()=>{
      list.focus({preventScroll:true});
      preview.scrollIntoView({block:'start'});
    });
    button(footer,'cancel','取消',close);
    const play=button(footer,'watch','试播',()=>{
      if(closed)return;
      if(error.textContent)update();
      if(!pending)return;
      try{watch(pending);}
      catch(e){fail(e?.message||'试播失败，请重试。');}
    });
    play.hidden=typeof watch!=='function'||!clips.length;
    const confirm=button(footer,'apply','应用校时',()=>{
      if(closed||!pending)return;
      try{
        if(apply(pending)===true)close();
        else fail('未能应用校时，请检查时间线后重试。');
      }catch(e){fail(e?.message||'应用校时失败，请重试。');}
    });
    function close(){
      if(closed)return;
      closed=true;
      if(dialog.open)dialog.close();
      dialog.remove();
      if(previous?.isConnected)previous.focus({preventScroll:true});
      onClose?.();
    }
    function makeRow(i){
      const cue=captions[i];
      const row=el(list,'li','row');
      row.dataset.index=i;
      const title=el(row,'div','title');
      el(title,'span','index',pad(i+1));
      el(title,'span','text',cue.text);
      const times=el(row,'div','times');
      el(times,'span','before',period(cue)).ariaLabel='原时码 '+period(cue);
      el(times,'span','arrow','→').ariaHidden='true';
      const after=el(times,'span','after');
      const shot=el(row,'div','shot');
      const video=el(shot,'span','video','视频');
      video.ariaHidden='true';
      const img=el(shot,'img','thumb');
      Object.assign(img,{loading:'lazy',decoding:'async',alt:'',draggable:false});
      img.onload=()=>{img.hidden=false;};
      img.onerror=()=>{img.hidden=true;};
      const desc=el(shot,'div','desc');
      const ident=el(desc,'div','ident');
      return {i,after,shot,img,video,name:el(ident,'div','name'),speed:el(ident,'span','speed'),
        source:el(desc,'div','source'),cut:el(desc,'div','cut'),transition:el(desc,'div','transition')};
    }
    function transitionLabel(j,next,valid){
      const {type,duration}=clips[j].transition;
      const original=cutFrame(film.spans,j)+1,frame=cutFrame(next.spans,j)+1;
      return names[type]+' '+duration+' 秒 · '+(valid?'':'原')+'中点第 '+frame+' 帧'+
        (original!==frame?'（原第 '+original+' 帧）':'');
    }
    function draw(result){
      const updated=result?.sequence;
      const next=updated&&fit.checked?measure(updated.clips):film;
      const index=Number(clip.value);
      rows.forEach(({i,after,shot,img,video,name,speed,source,cut,transition},pos)=>{
        after.textContent=updated?period(updated.captions[i]):'待调整';
        after.ariaLabel='新时码 '+after.textContent;
        shot.hidden=!fit.checked;
        if(shot.hidden)return;
        const j=index+pos,item=clips[j],span=updated&&next.spans[j];
        video.hidden=item?.kind!=='video';
        speed.hidden=source.hidden=video.hidden;
        if(!video.hidden){
          const from=item.start??0,to=from+item.duration*(item.speed??1);
          speed.textContent=speedText(item.speed)+' → '+(updated?speedText(updated.clips[j].speed):'待确认');
          source.textContent='片源 '+clock(ms(from))+' – '+clock(ms(to))+(item.muted?' · 已静音':'');
        }else speed.textContent=source.textContent='';
        const url=item?.kind==='image'&&localImage.test(item.url)?item.url:'';
        if(img.getAttribute('src')!==url){
          img.hidden=!url;
          if(url)img.src=url;
          else img.removeAttribute('src');
        }
        name.title=name.textContent=item?clipName(j):'缺少对应镜头';
        cut.textContent=span?(item.transition?'入场 ':'切入 ')+clock(frameMs(span.first))+' · 第 '+(span.first+1)+'–'+span.endFrame+' 帧':'切点待确认';
        const transitions=[];
        if(item?.transition)transitions.push(transitionLabel(j,next,updated));
        if(pos===rows.length-1&&clips[j+1]?.transition)
          transitions.push('出场 · '+transitionLabel(j+1,next,updated));
        transition.textContent=transitions.join('\n');
      });
      const length=updated?ms(updated.captions[+last.value].end)-ms(updated.captions[+first.value].start):null;
      summary.textContent=rows.length+' 句'+(length==null?'':' · '+length/1000+' 秒');
      const beyond=updated&&globalThis.YukiiCaptions.frameAt(updated.captions.at(-1).end,fps)>next.frames;
      note.textContent=[sequence.captionsHidden?'字幕轨已隐藏。':'',beyond?'超出画面的字幕不会导出。':'',
        !fit.checked?'仅调整所选字幕，画面和音频保持原位。':motion.checked?
          '保留视频入出点，原声随视频变速，独立音轨不动。转场按中点对齐。':'图片切点按输出帧对齐，帧号从 1 开始。'].filter(Boolean).join(' ');
    }
    function fail(message){
      error.textContent=message;
      status.textContent='';
    }
    function update(){
      pending=null;
      play.disabled=confirm.disabled=true;
      clip.disabled=!fit.checked;
      clip.parentElement.hidden=!fit.checked;
      motionLabel.hidden=motion.disabled=!fit.checked;
      const firstIndex=+first.value,lastIndex=+last.value;
      const count=lastIndex-firstIndex+1;
      guide.textContent=!clips.length?'主轨没有可同步的镜头。':!fit.checked?
        '每句对应一个镜头，可选同步视频和转场。':
        (motion.checked?'连续匹配 '+count+' 个镜头。':'仅匹配 '+count+' 张硬切图片。')+
        (+clip.value+count===clips.length?'片尾跟随末句结束。':'保留所选区间的首尾边界。');
      try{
        const settings={first:firstIndex,last:lastIndex,startMs:start.valueAsNumber,endMs:end.valueAsNumber,
          clipStart:fit.checked?+clip.value:null,adaptMotion:fit.checked&&motion.checked};
        if(!Number.isInteger(settings.startMs)||!Number.isInteger(settings.endMs))
          throw Error('请输入完整的整数毫秒。');
        const result=globalThis.YukiiRetimePlan.plan(sequence,settings);
        draw(result);
        error.textContent='';
        status.textContent=result.changed?'将调整 '+count+' 句字幕'+(fit.checked?'和对应镜头':''):'时间尚未改变';
        if(result.changed)pending=settings;
        play.disabled=confirm.disabled=!pending;
      }catch(e){
        draw(null);
        fail(e?.message||'请检查字幕范围和时间。');
      }
    }
    function original(){
      return [ms(captions[+first.value].start),ms(captions[+last.value].end)];
    }
    function slide(delta){
      if(delta!=null&&Number.isInteger(start.valueAsNumber)&&Number.isInteger(end.valueAsNumber)){
        start.value=start.valueAsNumber+delta;
        end.value=end.valueAsNumber+delta;
        return stretch();
      }
      const [a,b]=original();
      if(delta!=null)shift.value=delta;
      const offset=shift.valueAsNumber;
      start.value=Number.isInteger(offset)?a+offset:'';
      end.value=Number.isInteger(offset)?b+offset:'';
      update();
    }
    function stretch(){
      const [a,b]=original();
      const delta=start.valueAsNumber-a;
      shift.value=delta===end.valueAsNumber-b?delta:'';
      update();
    }
    function set(field,t){
      field.value=t;
      stretch();
    }
    function reset(){
      shift.value=0;
      slide();
    }
    function select(a,b){
      first.value=a;
      last.value=b;
      list.replaceChildren();
      rows=Array.from({length:b-a+1},(_,j)=>makeRow(a+j));
      list.scrollTop=0;
      const frame=globalThis.YukiiCaptions.frameAt(captions[a].start,fps);
      // In the overlapping part, suggest the shot that owns the cue's frame.
      const nearby=film.spans.findIndex((_,i)=>cutFrame(film.spans,i)>frame);
      clip.value=frame>=film.frames?0:nearby<0?clips.length-1:Math.max(0,nearby-1);
      reset();
    }
    first.onchange=()=>select(+first.value,Math.max(+first.value,+last.value));
    last.onchange=()=>select(Math.min(+first.value,+last.value),+last.value);
    shift.oninput=()=>slide();
    start.oninput=end.oninput=stretch;
    fit.onchange=()=>{
      if(!fit.checked)motion.checked=false;
      update();
    };
    motion.onchange=clip.onchange=update;
    dialog.onkeydown=dialog.onkeyup=e=>e.stopPropagation();
    dialog.oncancel=e=>{e.preventDefault();close();};
    dialog.onclose=close;
    if(captions.length)select(0,lastIndex);
    else{
      tools.inert=true;
      play.disabled=confirm.disabled=true;
      fail('请先添加字幕。');
    }
    dialog.showModal();
    shift.focus({preventScroll:true});
    return {close};
  }
  return {open};
})();
