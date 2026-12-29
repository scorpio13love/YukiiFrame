// Replacement shots leave the original picture track and all audio intact.
window.YukiiCutaways=(()=>{
  'use strict';
  const first=(item,fps)=>window.YukiiReplace.boundary(item.at,fps);
  const end=(item,fps,items)=>window.YukiiReplace.bounds(item,fps,items).end;
  const display=n=>Number(n.toFixed(6));

  function add(parent,tag,cls,text){
    const el=document.createElement(tag);
    if(cls)el.className=cls;
    if(text!=null)el.textContent=text;
    parent.append(el);
    return el;
  }

  function create({frame,notify}){
    const box=add(frame,'div','tl-cutaway-preview');
    box.hidden=true;
    box.setAttribute('aria-hidden','true');
    let layer;

    function clear(){
      box.hidden=true;
      delete box.dataset.id;
      if(!layer)return;
      const {media,video}=layer;
      layer=null;
      media.onerror=media.onload=media.onloadedmetadata=media.onloadeddata=media.onseeked=null;
      if(video)media.pause();
      media.removeAttribute('src');
      if(video)media.load();
      media.remove();
    }

    function sync(current,force){
      const {media,time,running,speed}=current;
      if(current.failed||!media.readyState)return;
      if(!running)media.pause();
      if(media.playbackRate!==speed)media.playbackRate=speed;
      const target=Math.min(time,Math.max(0,media.duration-.0001));
      const tolerance=force||!running||media.paused ? .0001 : .08*speed;
      if(Math.abs(media.currentTime-target)>tolerance)media.currentTime=target;
      if(running&&media.paused&&!media.ended&&!current.starting){
        current.starting=true;
        media.play().catch(error=>{
          if(current===layer&&current.running&&error.name!=='AbortError')media.onerror();
        }).finally(()=>{current.starting=false;});
      }
    }

    function prepare(item){
      clear();
      const video=item.kind==='video';
      const media=add(box,video?'video':'img');
      const current=layer={media,video,url:item.url};
      media.draggable=false;
      media.onerror=()=>{
        if(current!==layer||current.failed)return;
        current.failed=box.hidden=true;
        if(video)media.pause();
        notify('替换镜头无法预览，请检查素材或更换编码格式');
      };
      if(video){
        media.defaultMuted=media.muted=media.playsInline=true;
        media.volume=0;
        media.preload='auto';
        media.onloadedmetadata=()=>sync(current,true);
        media.onloadeddata=media.onseeked=()=>{
          if(current===layer&&!current.failed&&!media.seeking&&media.readyState>=2)box.hidden=false;
        };
      }else{
        media.alt='';
        media.onload=()=>{if(current===layer)box.hidden=false;};
      }
      media.src=item.url;
    }

    function preview(items,t,running,fps){
      const index=Math.floor((t+.5e-6)*fps);
      const item=items.find(c=>!c.disabled&&first(c,fps)<=index&&index<end(c,fps,items));
      if(!item){
        if(layer)clear();
        return false;
      }
      if(layer?.url!==item.url||layer.video!==(item.kind==='video'))prepare(item);
      // Elapsed time follows the snapped output frame, not the raw in-point.
      // Fade-out, however, uses the stored duration, just like the renderer.
      const local=(index-first(item,fps))/fps;
      const gain=Math.min(1,item.fadeIn?local/item.fadeIn:1,
        item.fadeOut?(item.duration-local)/item.fadeOut:1);
      box.style.opacity=Math.max(0,gain);
      layer.media.style.objectFit=item.fit||'cover';
      if(layer.video){
        const speed=item.speed??1,time=(item.start??0)+local*speed;
        const cut=layer.id!==item.id||layer.speed!==speed||layer.time>time;
        layer.time=time;
        layer.speed=speed;
        layer.running=running;
        sync(layer,cut);
      }
      if(layer.id!==item.id)box.dataset.id=layer.id=item.id;
      return !layer.failed;
    }
    function pause(){
      if(!layer?.video)return;
      layer.running=false;
      sync(layer,true);
    }

    function edit({panel,item,items,fps,commit,seek,remove,replace,locate,mark}){
      const video=item.kind==='video';
      const from=first(item,fps),to=end(item,fps,items),frames=to-from;
      const start=item.start??0,speed=item.speed??1;
      const root=add(panel,'div','tl-cutaway-props');
      root.classList.toggle('tl-cutaway-off',!!item.disabled);
      const title=add(root,'div','tl-cutaway-title');
      const name=add(title,'strong',null,item.name||'替换镜头');
      name.title=name.textContent;
      function button(parent,key,label,hint,handler){
        const el=add(parent,'button',null,label);
        el.type='button';
        el.dataset.action='cutaway'+key;
        el.title=hint;
        el.onclick=()=>handler();
        return el;
      }
      const toggle=button(title,'Toggle',item.disabled?'启用替换':'切回原片',
        item.disabled?'启用此镜头，不改变原声':'暂时停用替换，预览和导出均显示原片',()=>{
          if(item.disabled)delete item.disabled;
          else item.disabled=true;
          commit();
        });
      toggle.setAttribute('aria-pressed',String(!item.disabled));
      const info=add(root,'div','tl-cutaway-info');
      add(info,'span',null,frames?'第 '+(from+1)+' – '+to+' 帧 · '+display(frames/fps)+' 秒':'当前帧率下不足一帧');
      add(info,'span',null,item.disabled?'原片':'保留原声');
      const fields=add(root,'div','tl-cutaway-fields');

      function field(key,label,value,min,max,integer=false){
        const input=add(add(fields,'label',null,label),'input');
        input.dataset.field=key;
        input.type='number';
        input.min=min;input.max=display(max);
        input.step=integer?'1':'any';
        input.value=display(value);
        input.onkeydown=e=>{
          if(e.key==='Escape'){
            e.preventDefault();e.stopPropagation();
            input.value=display(value);
          }
          if(e.key==='Enter'&&!e.isComposing)input.blur();
        };
        input.onchange=()=>{
          const entered=input.valueAsNumber;
          const fail=message=>{input.value=display(value);notify(message);};
          if(entered===display(value))return;
          // Exact frame durations can have more digits than the field shows.
          const next=entered===display(max)?max:entered;
          if(!Number.isFinite(next)||next<min||next>max||(integer&&!Number.isInteger(next)))
            return fail(label+'应为 '+min+' 至 '+display(max)+(integer?' 之间的整数':' 之间的数值'));
          let patch;
          if(key==='first'){
            patch={at:(next-1)/fps};
          }else if(key==='frames'){
            patch={duration:next/fps};
            // An exact half-frame in-point can round to either neighbour
            // after adding an odd count. Preserve the displayed first frame.
            if(end({...item,...patch},fps,items)-from!==next)patch.at=from/fps;
            for(const k of ['fadeIn','fadeOut'])if(item[k]>patch.duration)patch[k]=patch.duration;
          }else patch={[key]:next};
          const candidate={...item,...patch};
          if(candidate.at+candidate.duration>600+1e-6)
            return fail('替换镜头不能超过 10 分钟，请提前起点或缩短长度');
          if(video&&(candidate.start??0)+candidate.duration*(candidate.speed??1)>item.sourceDuration+1e-6)
            return fail('视频剩余素材不足，请提前源入点、降低速度或缩短长度');
          if((key==='frames'||key==='first')&&first(candidate,fps)>=end(candidate,fps,items))
            return fail('替换镜头至少需要一帧，请增加长度');
          Object.assign(item,patch);
          commit(key==='first'?first(item,fps)/fps:key==='frames'?(end(item,fps,items)-1)/fps:undefined);
        };
      }
      field('first','起始帧',from+1,1,600*fps,true);
      field('frames','长度 (帧)',frames,1,600*fps-from,true);
      const fit=add(add(fields,'label',null,'画面适配'),'select');
      fit.dataset.field='fit';
      fit.add(new Option('裁剪填充','cover'));
      fit.add(new Option('完整画面','contain'));
      fit.value=item.fit||'cover';
      fit.onchange=()=>{
        if(fit.value===(item.fit||'cover'))return;
        item.fit=fit.value;
        commit();
      };
      if(video){
        field('start','源入点 (秒)',start,0,Math.min(item.sourceDuration,86400));
        field('speed','速度 (倍)',speed,.25,4);
      }
      field('fadeIn','淡入 (秒)',item.fadeIn??0,0,item.duration);
      field('fadeOut','淡出 (秒)',item.fadeOut??0,0,item.duration);
      if(video){
        const source=add(root,'div','tl-cutaway-source',
          '源 '+display(start)+' – '+display(start+item.duration*speed)+' / '+display(item.sourceDuration)+' 秒');
        source.title=source.textContent;
      }
      const actions=add(root,'div','tl-cutaway-actions');
      button(actions,'Seek','起点','跳转到替换镜头首帧',()=>seek(from/fps));
      button(actions,'Mark','设区间','将此镜头设为工作区间',mark);
      if(locate)button(actions,'Locate','来源','在画布上定位素材来源',locate);
      button(actions,'Replace','更换','选择新的替换素材',replace);
      button(actions,'Delete','移除','移除替换镜头，恢复原片',remove);
    }
    return {preview,pause,clear,edit};
  }
  return {create};
})();
