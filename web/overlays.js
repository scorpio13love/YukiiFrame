// Existing picture-in-picture clips stay muted until their track is enabled.
window.YukiiOverlays=(()=>{
  'use strict';
  const clamp=(v,min=0,max=1)=>Math.max(min,Math.min(max,v));
  const round=v=>Math.round(v*1e6)/1e6;
  const percent=v=>v*100+'%';
  const corners=['nw','ne','sw','se'];

  function add(parent,tag,cls,text){
    const el=document.createElement(tag);
    if(cls)el.className=cls;
    if(text!=null)el.textContent=text;
    parent.append(el);
    return el;
  }

  function place(box,{left,top,width,height}){
    Object.assign(box.style,{left:percent(left),top:percent(top),width:percent(width),height:percent(height)});
  }

  function rows(edit){
    return edit.videoTracks?.length?edit.videoTracks:(edit.overlays||[]).map(()=>({muted:true}));
  }
  function materialize(edit){
    if(!edit.videoTracks?.length){
      edit.videoTracks=rows(edit);
      (edit.overlays||[]).forEach((item,i)=>item.track=i);
    }
    return edit.videoTracks;
  }
  function order(edit){
    edit.overlays?.sort((a,b)=>a.track-b.track);
  }
  function reorder(edit,index,next){
    const tracks=materialize(edit);
    [tracks[index],tracks[next]]=[tracks[next],tracks[index]];
    for(const item of edit.overlays||[]){
      if(item.track===index)item.track=next;
      else if(item.track===next)item.track=index;
    }
    order(edit);
  }
  function check(edit,previous){
    const items=edit.overlays||[];
    if(previous?.videoTracks?.some(t=>t.locked)){
      for(const saved of previous.overlays||[]){
        if(!previous.videoTracks[saved.track]?.locked)continue;
        const now=items.find(c=>c.id===saved.id);
        // Renumbering below a locked lane does not change its media.
        if(!now||JSON.stringify({...saved,track:now.track})!==JSON.stringify(now))
          return '视频轨已锁定，请先解锁';
      }
    }
    if(!edit.videoTracks?.length)return;
    const waiting=new Map();
    for(const c of [...items].sort((a,b)=>a.at-b.at)){
      if(c.at+1e-6<waiting.get(c.track))return '同一视频轨上的片段不能重叠，已还原';
      waiting.set(c.track,c.at+c.duration);
    }
  }
  function manage(host,edit,{focus,selected,close,save,insert}){
    const tracks=rows(edit),clips=edit.overlays||[],index=c=>c.track??clips.indexOf(c);
    const current=selected&&clips.includes(selected)?index(selected):-1;
    const panel=add(host,'section','vt-controls');
    function button(row,key,text,title,fn,disabled=false,pressed){
      const b=add(row,'button','vt-'+key,text);
      b.type='button';b.title=title;b.disabled=disabled;
      b.setAttribute('aria-label',title);
      if(pressed!==undefined)b.setAttribute('aria-pressed',String(pressed));
      b.onclick=fn;
      return b;
    }
    const head=add(panel,'header');
    add(head,'strong',null,'视频轨道');
    button(head,'new','＋ 新轨','新建空白视频轨',()=>{
      const count=materialize(edit).push({muted:true});save(count-1);
    },tracks.length>=12);
    button(head,'back','完成','返回片段参数',close);
    add(panel,'small',null,current>=0?'选中 '+(selected.name||'片段')+' · 移入其他轨道时保留时间位置':'上层覆盖下层，隐藏时同时关闭原声');
    const list=add(panel,'div','vt-list');
    function card(i){
      const row=add(list,'div','vt-card');
      row.dataset.track=i;
      row.classList.toggle('vt-focused',i===focus);
      const meta=add(row,'div','vt-meta');
      add(meta,'b',null,'V'+(i+2));
      return {row,meta};
    }
    for(let i=tracks.length-1;i>=0;i--){
      const t=tracks[i],members=clips.filter(c=>index(c)===i);
      const {row,meta}=card(i),name=add(meta,'input');
      name.type='text';name.maxLength=32;
      name.placeholder='视频轨 '+(i+2);name.value=t.name||'';
      name.setAttribute('aria-label','V'+(i+2)+' 名称');
      name.disabled=!!t.locked;
      name.onkeydown=e=>{
        if(e.isComposing)return;
        if(e.key==='Escape'){name.value=t.name||'';name.blur();}
        if(e.key==='Enter')name.blur();
      };
      name.onchange=()=>{
        const value=name.value.trim();
        if((t.name||'')===value)return;
        materialize(edit)[i].name=value;save(i);
      };
      add(meta,'small',null,members.length+' 段');
      button(meta,'up','↑','轨道上移',()=>{reorder(edit,i,i+1);save(i+1);},
        !!(t.locked||i===tracks.length-1||tracks[i+1].locked));
      button(meta,'down','↓','轨道下移',()=>{reorder(edit,i,i-1);save(i-1);},
        !!(t.locked||!i||tracks[i-1].locked));
      const actions=add(row,'div','vt-buttons');
      for(const [key,off,on] of [['locked','锁定','解锁'],['hidden','隐藏','显示'],['muted','静音','启声']]){
        const pressed=key==='muted'?t.muted!==false:!!t[key];
        const title=pressed?on:off;
        button(actions,key,title,title+' V'+(i+2),()=>{
          materialize(edit)[i][key]=!pressed;save(i);
        },false,pressed);
      }
      if(current>=0&&current!==i){
        const busy=members.some(c=>selected.at<c.at+c.duration-1e-6&&selected.at+selected.duration>c.at+1e-6);
        button(actions,'move',busy?'重叠':'移入',busy?'目标位置有重叠':'将所选片段移入 V'+(i+2),()=>{
          materialize(edit);selected.track=i;order(edit);save(i);
        },!!(busy||t.locked||tracks[current].locked));
      }
      button(actions,'add','＋','从播放头添加全尺寸素材',()=>insert(i),!!t.locked||clips.length>=48||!edit.clips.length);
      if(!members.length)button(actions,'delete','×','移除空轨',()=>{
        materialize(edit).splice(i,1);
        for(const c of clips)if(c.track>i)c.track--;
        if(!edit.videoTracks.length)delete edit.videoTracks;
        save(Math.max(-1,i-1));
      },!!t.locked);
    }
    const {meta}=card(-1);
    add(meta,'strong',null,'主画面');
    add(meta,'small',null,edit.clips.length+' 段');
    button(meta,'main',edit.mainMuted?'启声':'静音','主画面原声',()=>{
      if(edit.mainMuted)delete edit.mainMuted;else edit.mainMuted=true;
      save(-1);
    },false,!!edit.mainMuted);
    const target=list.querySelector('.vt-focused');
    if(target){
      list.scrollTop=Math.max(0,target.offsetTop-list.clientHeight/3);
      list.scrollLeft=Math.max(0,target.offsetLeft-4);
    }
  }

  function create({frame,notify}){
    const stack=add(frame,'div','tl-overlay-stack');
    stack.hidden=true;
    stack.setAttribute('aria-hidden','true');
    const outline=add(stack,'div','tl-overlay-transform');
    outline.hidden=true;
    outline.title='拖动调整位置，拖动四角缩放';
    for(const corner of corners)add(outline,'i','tl-overlay-handle').dataset.corner=corner;
    const layers=new Map();
    let ratio=0, playing=false, selected, editor, drag;

    // Fit into a scaled frame first. Position refers to the remaining space,
    // so x=1 always aligns the actual visible right edge, even for a portrait.
    function layout(layer,item=layer.item){
      if(!ratio||!layer.aspect)return;
      const width=item.scale*Math.min(1,layer.aspect/ratio);
      const height=item.scale*Math.min(1,ratio/layer.aspect);
      const rect={left:item.x*(1-width),top:item.y*(1-height),width,height};
      place(layer.box,rect);
      layer.rect=rect;
      layer.x=item.x;layer.y=item.y;layer.scale=item.scale;
    }

    function selection(){
      const layer=layers.get(selected?.id);
      const show=!playing && layer?.rect && selected===editor?.item && editor?.panel.isConnected;
      outline.hidden=!show;
      if(!show)return;
      const rect=layer.rect;
      place(outline,rect);
      outline.toggleAttribute('data-flip',rect.left+rect.width>.7 && rect.top+rect.height>.6);
    }

    function resize(){
      const {width,height}=frame.getBoundingClientRect();
      if(!width||!height||ratio===width/height)return;
      cancel();
      ratio=width/height;
      for(const layer of layers.values())layout(layer);
      selection();
    }
    const observer=new ResizeObserver(resize);

    function sync(layer){
      const {media,item,elapsed}=layer;
      if(!media.readyState||layer.failed)return;
      const start=item.start??0;
      const end=Math.min(start+item.duration,item.sourceDuration??Infinity,media.duration);
      const time=Math.max(start,Math.min(start+elapsed,end-.001));
      if(!playing)media.pause();
      const tolerance=playing&&!media.paused ? .09 : .0001;
      if(Math.abs(media.currentTime-time)>tolerance)media.currentTime=time;
      if(playing&&media.paused&&!media.ended&&!layer.starting){
        layer.starting=true;
        media.play().catch(error=>{
          if(playing&&error.name!=='AbortError')media.onerror?.();
        }).finally(()=>{layer.starting=false;});
      }
    }

    function createLayer(item){
      const box=add(stack,'div','tl-overlay-layer');
      box.dataset.id=item.id;
      box.hidden=true;
      const video=item.kind==='video';
      const media=add(box,video?'video':'img');
      const layer={box,media,video,item,url:item.url};
      layers.set(item.id,layer);
      media.draggable=false;
      media.onerror=()=>{
        if(layer.failed)return;
        layer.failed=true;
        notify('无法预览画中画，请检查素材与浏览器支持的编码');
      };
      const ready=()=>{
        const aspect=video?media.videoWidth/media.videoHeight:media.naturalWidth/media.naturalHeight;
        if(!Number.isFinite(aspect)||aspect<=0)return media.onerror();
        layer.aspect=aspect;
        layout(layer);
        if(video)sync(layer);
        box.hidden=false;
        selection();
      };
      if(video){
        media.defaultMuted=media.muted=media.playsInline=true;
        media.preload='auto';
        media.onloadedmetadata=ready;
      }else{
        media.alt='';
        media.onload=ready;
      }
      media.src=item.url;
      return layer;
    }

    function discard(id){
      const {media,box,video}=layers.get(id);
      layers.delete(id);
      media.onload=media.onloadedmetadata=media.onerror=null;
      if(video)media.pause();
      media.removeAttribute('src');
      if(video)media.load();
      box.remove();
    }

    function preview(items,t,running,current,tracks=[]){
      if(drag&&(running||current!==selected))cancel();
      selected=current;
      playing=running;
      const active=new Set();
      for(const [index,item] of items.entries()){
        const track=tracks[item.track];
        if(track?.hidden)continue;
        if(t<item.at||t>=item.at+item.duration-1e-12)continue;
        active.add(item.id);
        if(!ratio){observer.observe(frame);resize();}
        let layer=layers.get(item.id);
        if(layer&&(layer.url!==item.url||layer.video!==(item.kind==='video'))){
          discard(item.id);
          layer=null;
        }
        layer??=createLayer(item);
        layer.box.style.zIndex=index;
        layer.item=item;
        const elapsed=layer.elapsed=t-item.at;
        const gain=Math.min(1,item.fadeIn?elapsed/item.fadeIn:1,
          item.fadeOut?(item.duration-elapsed)/item.fadeOut:1);
        layer.media.style.opacity=clamp(gain*item.opacity);
        if(layer.video){
          layer.media.muted=track?.muted!==false;
          layer.media.volume=clamp(gain);
          sync(layer);
        }
        if(drag?.layer!==layer&&(item.x!==layer.x||item.y!==layer.y||item.scale!==layer.scale))layout(layer);
      }
      if(drag&&!active.has(selected.id))cancel();
      for(const id of layers.keys())if(!active.has(id))discard(id);
      stack.hidden=!layers.size;
      selection();
      return !!layers.size;
    }

    function pause(){
      playing=false;
      for(const layer of layers.values())if(layer.video)sync(layer);
      selection();
    }

    function clear(){
      cancel();
      observer.disconnect();
      for(const id of layers.keys())discard(id);
      editor=selected=null;
      ratio=0;
      playing=false;
      outline.hidden=stack.hidden=true;
    }

    // Keep a temporary transform outside project data until the pointer lifts.
    function finish(){
      const current=drag;
      drag=null;
      window.removeEventListener('keydown',escape,true);
      window.removeEventListener('blur',cancel);
      if(outline.hasPointerCapture(current.id))outline.releasePointerCapture(current.id);
      return current;
    }
    function cancel(){
      if(!drag)return;
      const {layer}=finish();
      layout(layer);
      editor.update(layer.item);
      selection();
    }
    function escape(e){
      if(e.key!=='Escape')return;
      e.preventDefault();e.stopPropagation();cancel();
    }
    outline.onclick=e=>e.stopPropagation();
    outline.onpointerdown=e=>{
      e.preventDefault();e.stopPropagation();
      if(e.button!==0||drag||outline.hidden)return;
      const layer=layers.get(selected.id);
      drag={id:e.pointerId,x:e.clientX,y:e.clientY,corner:e.target.dataset.corner,
        frame:frame.getBoundingClientRect(),rect:layer.rect,layer};
      outline.setPointerCapture(e.pointerId);
      window.addEventListener('keydown',escape,true);
      window.addEventListener('blur',cancel);
    };
    outline.onpointermove=e=>{
      if(drag?.id!==e.pointerId)return;
      const {x,y,corner,rect,layer,frame:{width:w,height:h}}=drag;
      const dx=e.clientX-x,dy=e.clientY-y;
      let {width,height,left,top}=rect;
      let scale=selected.scale;
      if(corner){
        // Project the drag onto the image diagonal and pin the opposite corner.
        const west=corner.endsWith('w'), north=corner.startsWith('n');
        const u=width*w*(west?-1:1),v=height*h*(north?-1:1);
        scale=round(clamp(scale*(1+(dx*u+dy*v)/(u*u+v*v)),.08,1));
        const factor=scale/selected.scale;
        if(west)left+=width*(1-factor);
        if(north)top+=height*(1-factor);
        width*=factor;height*=factor;
      }else{
        left+=dx/w;top+=dy/h;
      }
      drag.draft={scale,x:width<1-1e-9?round(clamp(left/(1-width))):selected.x,
        y:height<1-1e-9?round(clamp(top/(1-height))):selected.y};
      layout(layer,drag.draft);
      editor.update(drag.draft);
      selection();
    };
    outline.onpointerup=e=>{
      if(drag?.id!==e.pointerId)return;
      const {draft}=finish();
      if(!draft||!editor.panel.isConnected||!Object.keys(draft).some(k=>draft[k]!==selected[k]))return;
      Object.assign(selected,draft);
      editor.commit();
    };
    outline.onpointercancel=outline.onlostpointercapture=e=>{
      if(drag?.id===e.pointerId)cancel();
    };

    function inspect(host,item,items,{commit,remove,move,locate,seek,track,trackCount,controls,split}){
      cancel();
      host.replaceChildren();
      const panel=add(host,'div','tl-overlay-props');
      const index=item.track??items.indexOf(item), video=item.kind==='video';
      const top=add(panel,'div','tl-overlay-title');
      const title=add(top,'strong',null,item.name||'画中画');
      title.title=title.textContent;
      const status=track?.hidden?'隐藏':video?(track?.muted===false?'原声':'静音'):'图片';
      const manage=add(top,'button','vt-open','V'+(index+2)+' · '+status);
      manage.title='管理视频轨道';manage.onclick=controls;
      const presets=add(panel,'div','tl-overlay-presets');
      presets.setAttribute('role','group');
      presets.setAttribute('aria-label','画中画位置预设');
      const fields=add(panel,'div','tl-overlay-fields');
      const actions=add(panel,'div','tl-overlay-actions');
      if(locate)add(panel,'div','tl-source');
      const inputs={};
      function update(values){
        for(const key of ['x','y','scale'])inputs[key].value=round(values[key]*100);
      }
      function field(key,label,min,max,factor=1){
        const input=inputs[key]=add(add(fields,'label',null,label),'input');
        input.dataset.field=key;
        input.type='number';
        input.step='any';
        input.min=round(min*factor);
        input.max=round(max*factor);
        const original=round((item[key]??0)*factor);
        input.value=original;
        input.onkeydown=e=>{
          if(e.key==='Escape'){
            e.stopPropagation();e.preventDefault();
            input.value=original;
          }
          if(e.key==='Enter'&&!e.isComposing)input.blur();
        };
        input.onchange=()=>{
          const value=input.valueAsNumber;
          if(!Number.isFinite(value)){input.value=original;return;}
          const next=clamp(round(value/factor),min,max);
          input.value=round(next*factor);
          if(next===(item[key]??0))return;
          item[key]=next;
          if(key==='start'||key==='duration'){
            if(item.sourceDuration)item.duration=Math.min(item.duration,Math.max(.05,round(item.sourceDuration-(item.start??0))));
            const sum=(item.fadeIn||0)+(item.fadeOut||0);
            if(sum>item.duration){
              if(item.fadeIn)item.fadeIn=Math.min(item.duration,round(item.duration*item.fadeIn/sum));
              if(item.fadeOut)item.fadeOut=item.duration-(item.fadeIn||0);
            }
          }
          commit(['start','at','duration'].includes(key)?item.at:undefined);
        };
      }
      field('x','水平 %',0,1,100);
      field('y','垂直 %',0,1,100);
      field('scale','缩放 %',.08,1,100);
      field('opacity','不透明度 %',0,1,100);
      field('fadeIn','淡入 (秒)',0,item.duration-(item.fadeOut||0));
      field('fadeOut','淡出 (秒)',0,item.duration-(item.fadeIn||0));
      field('at','起始 (秒)',0,600-item.duration);
      field('duration','时长 (秒)',.05,Math.min(600-item.at,(item.sourceDuration??Infinity)-(item.start??0)));
      if(video)field('start','入点 (秒)',0,Math.min(86400,(item.sourceDuration??Infinity)-.05));
      for(const [key,label,x,y] of [['nw','左上',0,0],['ne','右上',1,0],['center','居中',.5,.5],
        ['sw','左下',0,1],['se','右下',1,1]]){
        const button=add(presets,'button');
        button.type='button';
        button.title=label;
        button.setAttribute('aria-label',label);
        button.dataset.position=key;
        button.onclick=()=>{
          if(x===item.x&&y===item.y)return;
          item.x=x;item.y=y;
          commit();
        };
      }
      function action(key,label,callback,disabled=false){
        const button=add(actions,'button',null,label);
        button.type='button';
        button.dataset.action='overlay'+key;
        button.disabled=disabled;
        button.onclick=callback;
      }
      action('Seek','开头',()=>seek(item.at));
      action('Split','分割',split);
      action('Down','下移',()=>move(-1),index===0);
      action('Up','上移',()=>move(1),index===trackCount-1);
      action('Delete','移除',()=>remove());
      editor={item,panel,commit,update};
      selection();
    }

    return {preview,inspect,pause,clear};
  }
  return {create,rows,materialize,order,reorder,check,manage};
})();
