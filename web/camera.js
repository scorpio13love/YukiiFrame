// Normalized key times span the first through last *displayed* frame.
// x/y are fractions of available travel after cover fitting and zooming.
globalThis.YukiiCamera=(()=>{
  'use strict';
  const clamp=(v,min=0,max=1)=>Math.min(max,Math.max(min,v));
  const neutral={t:0,x:.5,y:.5,zoom:1};
  const pose=(key,t)=>({t,x:key.x,y:key.y,zoom:key.zoom});
  // Cubic progress with time handles fixed at 1/3 and 2/3. The outgoing
  // key owns the two heights. Omitted controls keep old projects linear.
  const linear=[1/3,2/3];
  const curves={linear:null,in:[0,1/3],out:[2/3,1],smooth:[0,1]};
  function progressAt(ease,u){
    if(!ease)return u;
    const [a,b]=ease,v=1-u;
    return u*(3*a*v*v+3*b*u*v+u*u);
  }
  function between(ease,l,r){
    if(!ease||l>=r)return;
    if(!l&&r===1)return [...ease];
    // Restrict the cubic to a sub-interval and normalize it. Integrating
    // its three derivative controls avoids cancellation near either end.
    const [a,b]=ease;
    const control=(x,y)=>a*(1-x)*(1-y)+(b-a)*(x+y-2*x*y)+(1-b)*x*y;
    const d0=control(l,l),d1=control(l,r),d2=control(r,r);
    const sum=d0+d1+d2;
    return sum?[clamp(d0/sum),clamp((d0+d1)/sum)]:undefined;
  }
  function reverse(keys){
    return keys.slice().reverse().map((k,i)=>{
      const key=pose(k,1-k.t),ease=keys[keys.length-i-2]?.ease;
      if(ease)key.ease=[1-ease[1],1-ease[0]];
      return key;
    });
  }
  function at(keys,t){
    if(!keys?.length)return pose(neutral,t);
    const i=keys.findIndex(k=>k.t>=t);
    if(i<=0)return pose(i===0?keys[0]:keys.at(-1),t);
    const a=keys[i-1],b=keys[i];
    if(b.t===t)return pose(b,t);
    const u=progressAt(a.ease,(t-a.t)/(b.t-a.t));
    const mix=field=>a[field]+(b[field]-a[field])*u;
    return {t,x:clamp(mix('x')),y:clamp(mix('y')),zoom:clamp(mix('zoom'),1,4)};
  }
  function apply(media,key){
    if(!key){
      if(media.style.transform){
        media.style.transform=media.style.transformOrigin=media.style.objectPosition='';
      }
      return;
    }
    const anchor=key.x*100+'% '+key.y*100+'%';
    media.style.objectPosition=anchor;
    media.style.transformOrigin=anchor;
    media.style.transform='scale('+key.zoom+')';
  }
  function portion(keys,from,to){
    const start=at(keys,from);
    if(from>=to||keys.length===1)return [pose(start,0)];
    const result=[pose(start,0)];
    for(let i=1;i<keys.length;i++){
      const a=keys[i-1],b=keys[i];
      if(b.t<=from||a.t>=to)continue;
      const span=b.t-a.t;
      const ease=between(a.ease,clamp((from-a.t)/span),clamp((to-a.t)/span));
      if(ease)result.at(-1).ease=ease;
      if(b.t<to)result.push(pose(b,(b.t-from)/(to-from)));
    }
    return [...result,pose(at(keys,to),1)];
  }
  function split(keys,count,left){
    const last=Math.max(count-1,1);
    return [portion(keys,0,clamp((left-1)/last)),portion(keys,clamp(left/last),1)];
  }
  function progress(frame,count){
    return count>1?clamp(frame/(count-1)):0;
  }
  function preset(name){
    const still={...neutral},end=pose(still,1);
    switch(name){
      case 'push':end.zoom=1.4;break;
      case 'pull':still.zoom=1.4;break;
      case 'right':still.zoom=end.zoom=1.3;still.x=0;end.x=1;break;
      case 'left':still.zoom=end.zoom=1.3;still.x=1;end.x=0;break;
    }
    return [still,end];
  }
  const icons={
    crop:'M4 8V4h4 M16 4h4v4 M4 16v4h4 M16 20h4v-4 M8 8h8v8H8z',
    grid:'M4 4h16v16H4z M9 4v16 M15 4v16 M4 9h16 M4 15h16',
    close:'M6 6l12 12 M6 18L18 6',
    play:'M7 4l12 8-12 8Z',pause:'M8 5v14M16 5v14',
    start:'M5 5v14 M18 5L8 12l10 7z',end:'M19 5v14 M6 5l10 7-10 7z',
    reset:'M4 4v6h6 M4 10a8 8 0 1 1 2 8',
    push:'M3 3l6 6 M21 3l-6 6 M3 21l6-6 M21 21l-6-6 M4 9h5V4 M15 4v5h5 M4 15h5v5 M15 20v-5h5',
    pull:'M3 3l6 6 M21 3l-6 6 M3 21l6-6 M21 21l-6-6 M3 8V3h5 M16 3h5v5 M3 16v5h5 M16 21h5v-5',
    left:'M4 12h16M10 6l-6 6 6 6',right:'M4 12h16M14 6l6 6-6 6',
    reverse:'M4 8h16l-4-4 M20 16H4l4 4',
    undo:'M10 5l-6 6 6 6 M4 11h10a6 6 0 0 1 6 6v2',
    redo:'M14 5l6 6-6 6 M20 11H10a6 6 0 0 0-6 6v2',
    add:'M12 2l10 10-10 10L2 12z M9 12h6 M12 9v6'
  };
  function icon(el,key){
    el.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="'+icons[key]+'"/></svg>';
  }
  function elem(host,tag,cls,text){
    const el=document.createElement(tag);
    if(cls)el.className='cam-'+cls;
    if(text!=null)el.textContent=text;
    host?.append(el);
    return el;
  }
  function button(host,cls,label,click,symbol=false){
    const b=elem(host,'button',cls);
    b.type='button';
    b.title=label;
    b.setAttribute('aria-label',label);
    if(icons[cls])icon(b,cls);
    if(!symbol)b.append(label);
    b.onclick=click;
    return b;
  }
  // Video conditioning shares crop gestures and history with timeline shots.
  function open({clip,width,height,fps,frames,save,dismiss,formats=null,frameLabel='首帧'}){
    const previous=document.activeElement, video=clip.kind==='video';
    const initialWidth=width,initialHeight=height;
    const dialog=elem(document.body,'dialog','editor');
    dialog.id=formats?'frameEditor':'cameraEditor';
    dialog.setAttribute('aria-labelledby','cam-heading');
    const head=elem(dialog,'header','head');
    icon(elem(head,'i','logo'),'crop');
    const title=elem(head,'h2','',formats?frameLabel+'取景':'镜头构图');
    title.id='cam-heading';
    elem(head,'span','name',clip.name||'未命名片段');
    const size=elem(head,'span','size',width+' × '+height);
    const undo=[],redo=[];
    const back=button(head,'undo','撤销构图调整 (Ctrl + Z)',()=>restore(undo,redo),true);
    const forward=button(head,'redo','重做构图调整 (Ctrl + Shift + Z)',()=>restore(redo,undo),true);
    button(head,'close','关闭',close,true);
    const body=elem(dialog,'div','body'), left=elem(body,'div','stage');
    const viewport=elem(left,'div','viewport');
    const view=elem(viewport,'div','view');
    view.tabIndex=0;
    view.setAttribute('aria-label','拖动画面调整构图，滚轮缩放');
    const media=elem(view,video?'video':'img','media');
    media.draggable=false;
    media.hidden=true;
    if(video)Object.assign(media,{muted:true,playsInline:true,preload:'auto'});
    else media.alt=formats?'模型输入预览':'构图预览';
    const grid=elem(view,'div','guides');
    const pending=elem(viewport,'div','pending','正在读取素材…');
    const transport=elem(left,'div','transport');
    button(transport,'start','首帧',()=>seek(0),true);
    const play=button(transport,'play','播放预览',toggle,true);
    button(transport,'end','尾帧',()=>seek(1),true);
    const clock=elem(transport,'span','clock');
    const frameNumber=elem(transport,'span','counter');
    const guide=button(transport,'grid','三分线',()=>{
      grid.hidden=!grid.hidden;
      guide.setAttribute('aria-pressed',String(!grid.hidden));
    },true);
    guide.setAttribute('aria-pressed','true');
    const rail=elem(formats?null:left,'div','rail');
    const scrub=elem(rail,'input','progress');
    Object.assign(scrub,{type:'range',min:0,max:1000,step:1,value:0});
    scrub.setAttribute('aria-label','片段内位置');
    scrub.oninput=()=>seek(scrub.valueAsNumber/1000);
    const ticks=elem(rail,'div','ticks');
    const aside=elem(body,'div','panel');
    elem(aside,'strong','',formats?'生成画幅':'运镜预设');
    const presets=elem(aside,'div','presets');
    let overview,area;
    if(formats){
      transport.replaceChildren();
      elem(transport,'span','clock',frameLabel+'预览');
      const info=elem(transport,'span','counter');
      media.addEventListener('load',()=>{info.textContent='原图 '+media.naturalWidth+' × '+media.naturalHeight;});
      transport.append(guide);
      for(const [value,label] of formats){
        const b=button(presets,'format',label,()=>{
          if(width+'x'+height===value)return;
          remember();
          [width,height]=value.split('x').map(Number);
          fit();seek(0);
        });
        b.value=value;
      }
      const map=elem(aside,'div','map');
      overview=elem(map,'div','overview');
      overview.title='点击或拖动原图中的取景框';
      const thumb=elem(overview,'img');
      thumb.alt='';thumb.draggable=false;thumb.src=clip.url;
      area=elem(overview,'div','area');
    }else for(const [name,label] of [['push','推近'],['pull','拉远'],['left','向左'],['right','向右']]){
      button(presets,name,label,()=>{
        remember();
        keys=preset(name);
        seek(0);
      });
    }
    const params=elem(aside,'div','params'), controls={};
    for(const [field,label,min,max] of [['zoom','缩放',100,400],['x','水平',0,100],['y','垂直',0,100]]){
      const row=elem(params,'label','param',label);
      const range=elem(row,'input',field), number=elem(row,'input','number');
      if(formats)range.classList.add('fc-'+field);
      range.type='range';number.type='number';
      for(const el of [range,number]){
        Object.assign(el,{min,max,step:1});
        el.setAttribute('aria-label',label+(el===range?'滑块':'百分比'));
      }
      range.oninput=()=>adjust({[field]:range.valueAsNumber/100},field);
      range.onchange=()=>{group=null;};
      number.onchange=()=>{
        if(Number.isFinite(number.valueAsNumber))adjust({[field]:clamp(number.valueAsNumber,min,max)/100});
        else refresh();
      };
      number.onkeydown=e=>{if(e.key==='Enter')number.blur();};
      elem(row,'span','','%');
      controls[field]={range,number};
    }
    const bar=elem(formats?null:aside,'div','bar');
    elem(bar,'strong','','关键帧');
    const count=elem(bar,'span','count');
    const flip=button(bar,'reverse','反向',()=>{
      const reversed=reverse(keys);
      if(reversed.some((k,i)=>i&&k.t<=reversed[i-1].t))return warn('关键帧过近，无法反向');
      remember();
      keys=reversed;
      seek(1-t);
    });
    const keysRow=elem(formats?null:aside,'div','keys');
    const add=button(keysRow,'add','加关键帧',()=>adjust({}));
    const remove=button(keysRow,'delete','移除',()=>{
      const i=current();
      if(i<=0||i===keys.length-1)return;
      remember();
      keys.splice(i,1);
      seek(t);
    });
    const freeze=button(keysRow,'freeze','固定当前',()=>{
      remember();
      keys=[pose(at(keys,t),0)];
      seek(t);
    });
    const editor=elem(formats?null:aside,'section','curve');
    const curvesHead=elem(editor,'div','curve-head');
    const segment=elem(curvesHead,'strong');
    const easeChoice=elem(curvesHead,'select');
    easeChoice.setAttribute('aria-label','运镜曲线');
    for(const [key,name] of Object.entries({linear:'线性',in:'缓入',out:'缓出',smooth:'缓入缓出',custom:'自定义'}))
      easeChoice.add(new Option(name,key));
    const graph=elem(editor,'div','graph');
    graph.innerHTML='<svg viewBox="0 0 240 80" preserveAspectRatio="none" aria-hidden="true"><path stroke="#566774" stroke-dasharray="3 3" d="M0 80L240 0"/><path class="cam-arms"/><path class="cam-path"/><circle r="4" fill="#fff"/></svg>';
    const interval=()=>{
      const next=keys.findIndex(k=>k.t>t);
      return next<0?keys.length-2:next-1;
    };
    function easeChange(values,id){
      const i=interval();
      if(i<0||drag)return;
      stop();remember(id);
      if(values)keys[i].ease=[...values];else delete keys[i].ease;
      refresh();
    }
    easeChoice.onchange=()=>easeChange(curves[easeChoice.value]===undefined?[.2,.8]:curves[easeChoice.value]);
    const handles=[0,1].map(j=>{
      const handle=elem(graph,'button','knot');
      handle.type='button';handle.setAttribute('role','slider');
      handle.title=(j?'结束':'起始')+'控制点 · 上下拖动或按方向键调整';
      handle.setAttribute('aria-label',handle.title);
      handle.setAttribute('aria-orientation','vertical');
      handle.style.left=(j+1)*100/3+'%';
      function move(v){
        const pair=[...(keys[interval()]?.ease||linear)];
        pair[j]=clamp(Math.round(v*100)/100,j?pair[0]:0,j?1:pair[1]);
        easeChange(pair,handle);
      }
      handle.onpointerdown=e=>{
        if(e.button||!e.isPrimary)return;
        stop();handle.setPointerCapture(e.pointerId);
      };
      handle.onpointermove=e=>{
        if(!handle.hasPointerCapture(e.pointerId))return;
        const r=graph.getBoundingClientRect();
        move((r.bottom-e.clientY)/r.height);
      };
      handle.onlostpointercapture=()=>{group=null;};
      handle.onkeydown=e=>{
        const amount={ArrowUp:1,ArrowDown:-1,ArrowRight:1,ArrowLeft:-1}[e.key];
        if(!amount)return;
        e.stopPropagation();e.preventDefault();
        move((keys[interval()].ease||linear)[j]+amount*(e.shiftKey ? .1 : .01));
      };
      handle.onkeyup=()=>{group=null;};
      return handle;
    });
    function showCurve(){
      const i=interval();
      editor.hidden=i<0;
      if(i<0)return;
      const key=keys[i],[a,b]=key.ease||linear;
      const u=clamp((t-key.t)/(keys[i+1].t-key.t));
      const point=graph.querySelector('circle');
      point.setAttribute('cx',240*u);point.setAttribute('cy',80*(1-progressAt(key.ease,u)));
      const signature=[i,a,b].join('/');
      if(editor.dataset.signature===signature)return;
      editor.dataset.signature=signature;
      segment.textContent='运镜 '+(i+1)+' → '+(i+2);
      easeChoice.value=Object.keys(curves).find(id=>{
        const [x,y]=curves[id]||linear;
        return Math.abs(x-a)+Math.abs(y-b)<1e-8;
      })||'custom';
      const y1=(1-a)*80,y2=(1-b)*80;
      graph.querySelector('.cam-path').setAttribute('d','M0 80C80 '+y1+' 160 '+y2+' 240 0');
      graph.querySelector('.cam-arms').setAttribute('d','M0 80L80 '+y1+' M240 0L160 '+y2);
      handles.forEach((handle,j)=>{
        handle.style.top=(1-(j?b:a))*100+'%';
        handle.setAttribute('aria-valuenow',Math.round(100*(j?b:a)));
        handle.setAttribute('aria-valuemin',j?Math.round(100*a):0);
        handle.setAttribute('aria-valuemax',j?100:Math.round(100*b));
      });
    }
    const help=elem(aside,'p','help');
    const footer=elem(dialog,'footer','footer');
    button(footer,'reset','重置居中',()=>{remember();keys=[{...neutral}];seek(0);});
    const message=elem(footer,'span','message');
    message.setAttribute('role','status');
    button(footer,'cancel','取消',close);
    const confirm=button(footer,'apply',formats?'应用取景':'应用构图',()=>{
      if(!ready||closed)return;
      const result=keys.length===1&&keys[0].zoom===1&&keys[0].x===.5&&keys[0].y===.5?
        null:structuredClone(keys);
      close();
      save(result,width,height);
    });
    if(formats)confirm.classList.add('fc-apply');
    const original=JSON.stringify(clip.camera||[neutral]);
    let keys=JSON.parse(original), t=0,drag,raf,started=0,closed=false,ready=false,playing=false;
    const current=()=>keys.findIndex(k=>Math.abs(t-k.t)<1e-9);
    const dirty=()=>!closed&&(width!==initialWidth||height!==initialHeight||JSON.stringify(keys)!==original);
    // During a drag or wheel gesture, keep one pre-edit snapshot. Applying
    // the dialog still produces exactly one entry in the project's history.
    let group,lastEdit=0;
    const snapshot=()=>({keys:structuredClone(keys),t,width,height});
    function remember(id){
      const now=performance.now();
      if(!id||group!==id||(id==='wheel'&&now-lastEdit>400)){
        undo.push(snapshot());
        if(undo.length>60)undo.shift();
      }
      lastEdit=now;
      group=id;
      redo.length=0;
    }
    function restore(source,target){
      if(!source.length||drag)return;
      target.push(snapshot());
      const state=source.pop();
      keys=state.keys;
      width=state.width;height=state.height;
      fit();
      seek(state.t);
    }
    const total=frames/fps;
    const frame=()=>Math.round(t*(frames-1));
    const pretty=seconds=>Math.round(seconds*100)/100+' 秒';
    const warn=text=>{message.textContent=text;};
    const timeInSource=()=>Math.max(clip.start,Math.min(media.duration-.001,clip.start+frame()/fps*(clip.speed||1)));
    function fit(){
      const w=Math.min(viewport.clientWidth,viewport.clientHeight*width/height);
      view.style.width=w+'px';view.style.height=w*height/width+'px';
      if(formats&&ready){
        const host=overview.parentElement;
        const scale=Math.min(host.clientWidth/media.naturalWidth,host.clientHeight/media.naturalHeight);
        overview.style.width=media.naturalWidth*scale+'px';
        overview.style.height=media.naturalHeight*scale+'px';
      }
    }
    function drawMarkerList(){
      ticks.replaceChildren();
      for(const [i,key] of keys.entries()){
        const b=button(ticks,'mark','关键帧 '+(i+1)+' · '+pretty(key.t*(frames-1)/fps),()=>seek(key.t),true);
        b.style.left=key.t*100+'%';
        b.setAttribute('aria-pressed',String(i===current()));
        if(!i||i===keys.length-1)continue;
        b.classList.add('cam-movable');
        b.title+=' · 拖动调整时间';
        let move;
        b.onpointerdown=e=>{
          if(e.button!==0||move||!e.isPrimary)return;
          stop();
          move={id:e.pointerId,x:e.clientX,start:key.t};
          b.setPointerCapture(e.pointerId);
        };
        b.onpointermove=e=>{
          if(move?.id!==e.pointerId)return;
          const start=keys[i-1].t+.001, end=keys[i+1].t-.001;
          if(start>end)return;
          const next=clamp(Math.round((move.start+(e.clientX-move.x)/ticks.clientWidth)*1000)/1000,start,end);
          if(Math.abs(next-key.t)<1e-9)return;
          remember(move);
          t=key.t=next;
          b.style.left=t*100+'%';
          if(video&&ready)media.currentTime=timeInSource();
          refresh();
        };
        b.onpointerup=b.onpointercancel=b.onlostpointercapture=e=>{
          if(move?.id!==e.pointerId)return;
          move=null;
          seek(key.t);
        };
      }
    }
    function refresh(rebuild=false){
      const k=at(keys,t);
      apply(media,k);
      for(const [name,{range,number}] of Object.entries(controls)){
        range.value=number.value=Math.round(k[name]*100);
      }
      clock.textContent=pretty(frame()/fps)+' / '+pretty(total);
      frameNumber.textContent=(frame()+1)+' / '+frames+' 帧';
      scrub.value=Math.round(t*1000);
      rail.style.setProperty('--time',t*100+'%');
      const i=current();
      back.disabled=!undo.length;
      forward.disabled=!redo.length;
      add.disabled=i>=0||keys.length>=8||frames<2;
      remove.disabled=i<=0||i===keys.length-1;
      flip.disabled=freeze.disabled=keys.length===1;
      count.textContent=keys.length+' / 8';
      help.textContent=keys.length===1?'拖动画面或滚轮缩放。移动播放头后再调整，即可创建运镜。':
        '点击菱形编辑，拖动中间的菱形调整时间。两帧之间调整构图会自动添加新帧。';
      confirm.disabled=!ready;
      play.disabled=!ready||frames<2;
      if(formats){
        size.textContent=width+' × '+height;
        for(const b of presets.children)b.setAttribute('aria-pressed',String(b.value===width+'x'+height));
        help.textContent='拖动预览或原图上的取景框，滚轮缩放。仅在第一段推理前裁剪，后续各段直接使用上段尾帧。';
        if(ready){
          const {w,h}=visible(k.zoom);
          area.style.width=w*100+'%';area.style.height=h*100+'%';
          area.style.left=k.x*(1-w)*100+'%';area.style.top=k.y*(1-h)*100+'%';
        }
        return;
      }
      showCurve();
      if(rebuild)drawMarkerList();
      else [...ticks.children].forEach((b,j)=>b.setAttribute('aria-pressed',String(j===i)));
    }
    function stop(){
      cancelAnimationFrame(raf);
      if(video)media.pause();
      if(!playing)return;
      playing=false;
      icon(play,'play');
      play.title='播放预览';play.setAttribute('aria-label',play.title);
    }
    function seek(next){
      stop();
      group=null;
      t=clamp(next);
      warn('');
      if(ready&&video)media.currentTime=timeInSource();
      refresh(true);
    }
    function tick(){
      if(!playing||closed)return;
      const elapsed=(performance.now()-started)/1000;
      t=progress(Math.floor(elapsed*fps),frames);
      if(video&&!media.ended&&Math.abs(media.currentTime-timeInSource())>.12*(clip.speed||1)){
        media.currentTime=timeInSource();
      }
      refresh();
      if(elapsed>=total)return seek(1);
      raf=requestAnimationFrame(tick);
    }
    function toggle(){
      if(playing)return seek(t);
      if(!ready||frames<2)return;
      if(t>=1)seek(0);
      started=performance.now()-frame()/fps*1000;
      playing=true;
      if(video){
        media.playbackRate=clip.speed||1;
        media.play().catch(e=>{
          if(!closed&&playing&&e.name!=='AbortError'){stop();warn('无法播放预览');}
        });
      }
      icon(play,'pause');
      play.title='暂停';play.setAttribute('aria-label',play.title);
      tick();
    }
    function adjust(values,id){
      stop();
      warn('');
      if(frames===1)t=0;
      const i=current(), next={...at(keys,t),...values};
      if(i<0&&keys.length===8){
        warn('已达 8 个关键帧，请先移除中间帧');
        return refresh();
      }
      if(i>=0&&Object.entries(values).every(([field,v])=>keys[i][field]===v))return refresh();
      remember(id);
      if(i>=0)Object.assign(keys[i],pose(next,keys[i].t));
      else{
        if(keys.length===1&&t<1)keys.push(pose(keys[0],1));
        const index=interval(),a=keys[index],b=keys[index+1];
        if(a?.ease&&b){
          const u=(t-a.t)/(b.t-a.t);
          next.ease=between(a.ease,u,1);
          a.ease=between(a.ease,0,u);
        }
        keys.push(next);
        keys.sort((a,b)=>a.t-b.t);
      }
      refresh(i<0);
    }
    function travel(zoom){
      const rect=view.getBoundingClientRect();
      const w=video?media.videoWidth:media.naturalWidth, h=video?media.videoHeight:media.naturalHeight;
      const scale=Math.max(rect.width/w,rect.height/h)*zoom;
      return {x:w*scale-rect.width,y:h*scale-rect.height};
    }
    // Fractions of the original image visible in the model's input.
    function visible(zoom){
      const ratio=width*media.naturalHeight/(height*media.naturalWidth);
      return {w:Math.min(1,ratio)/zoom,h:Math.min(1,1/ratio)/zoom};
    }
    if(formats){
      function moveArea(e){
        if(!drag||e.pointerId!==drag.id||!drag.map)return;
        const {box,dx,dy,w,h,k}=drag;
        const x=w<1?clamp((e.clientX-box.left-dx)/(box.width*(1-w))):k.x;
        const y=h<1?clamp((e.clientY-box.top-dy)/(box.height*(1-h))):k.y;
        adjust({x,y},drag);
      }
      overview.onpointerdown=e=>{
        if(!ready||drag||e.button!==0)return;
        const k=keys[0],box=overview.getBoundingClientRect(),{w,h}=visible(k.zoom);
        const active=e.target===area;
        drag={id:e.pointerId,map:true,k,box,w,h,
          dx:active?e.clientX-box.left-k.x*(1-w)*box.width:w*box.width/2,
          dy:active?e.clientY-box.top-k.y*(1-h)*box.height:h*box.height/2};
        overview.setPointerCapture(e.pointerId);
        if(!active)moveArea(e);
      };
      overview.onpointermove=moveArea;
      overview.onlostpointercapture=overview.onpointercancel=overview.onpointerup=e=>{
        if(drag?.map&&drag.id===e.pointerId)drag=null;
      };
    }
    view.onpointerdown=e=>{
      if(!ready||drag||e.button!==0)return;
      stop();
      const k=at(keys,t);
      drag={id:e.pointerId,x:e.clientX,y:e.clientY,k,span:travel(k.zoom)};
      view.setPointerCapture(e.pointerId);
      view.classList.add('cam-dragging');
    };
    view.onpointermove=e=>{
      if(!drag||drag.map||e.pointerId!==drag.id)return;
      const {k,span,x,y}=drag;
      if(span.x<.5&&span.y<.5)return warn('画面已铺满取景框，放大后可移动');
      adjust({x:span.x>.5?clamp(k.x-(e.clientX-x)/span.x):k.x,
        y:span.y>.5?clamp(k.y-(e.clientY-y)/span.y):k.y},drag);
    };
    view.onlostpointercapture=view.onpointercancel=view.onpointerup=e=>{
      if(drag?.id!==e.pointerId)return;
      drag=null;
      view.classList.remove('cam-dragging');
    };
    view.addEventListener('wheel',e=>{
      if(!ready||drag||e.ctrlKey||!e.deltaY)return;
      e.preventDefault();
      const k=at(keys,t),box=view.getBoundingClientRect();
      const zoom=clamp(Math.round(k.zoom*100)-Math.sign(e.deltaY)*5,100,400)/100;
      if(k.zoom===zoom)return;
      const before=travel(k.zoom),after=travel(zoom);
      const anchor=(axis,x)=>after[axis]<.5?k[axis]:
        clamp(((k[axis]*before[axis]+x)*zoom/k.zoom-x)/after[axis]);
      adjust({zoom,x:anchor('x',e.clientX-box.left),y:anchor('y',e.clientY-box.top)},'wheel');
    },{passive:false});
    dialog.onkeydown=e=>{
      if(e.isComposing||e.target.closest('input[type=number]'))return;
      if((e.ctrlKey||e.metaKey)&&['z','y'].includes(e.key.toLowerCase())){
        e.preventDefault();
        if(e.shiftKey||e.key.toLowerCase()==='y')restore(redo,undo);
        else restore(undo,redo);
        return;
      }
      if(e.target.closest('input,select'))return;
      if(formats){
        if(e.target!==view||!e.key.startsWith('Arrow'))return;
        e.preventDefault();
        const field=['ArrowLeft','ArrowRight'].includes(e.key)?'x':'y';
        const sign=['ArrowLeft','ArrowUp'].includes(e.key)?-1:1;
        adjust({[field]:clamp(keys[0][field]+sign*(e.shiftKey ? .1 : .01))});
        return;
      }
      if(e.key===' '&&!e.target.closest('button')){
        e.preventDefault();toggle();
      }
      if(e.key==='ArrowLeft'||e.key==='ArrowRight'){
        e.preventDefault();
        seek(progress(frame()+(e.key==='ArrowRight'?1:-1)*(e.shiftKey?10:1),frames));
      }
    };
    function close(){
      if(closed)return;
      closed=true;
      stop();
      observer.disconnect();
      media.onerror=media.onload=media.onloadeddata=null;
      media.removeAttribute('src');
      if(video)media.load();
      if(dialog.open)dialog.close();
      dialog.remove();
      dismiss();
      if(previous?.isConnected)previous.focus({preventScroll:true});
    }
    const observer=new ResizeObserver(fit);
    observer.observe(viewport);
    if(formats)observer.observe(overview.parentElement);
    dialog.oncancel=e=>{e.preventDefault();close();};
    dialog.onclose=close;
    const loaded=()=>{
      if(closed||ready)return;
      if(video&&(!media.videoWidth||!Number.isFinite(media.duration)||media.duration<=clip.start)){
        return media.onerror();
      }
      ready=true;media.hidden=false;pending.hidden=true;
      fit();seek(t);
    };
    if(video)media.onloadeddata=loaded;
    else media.onload=loaded;
    media.onerror=()=>{
      if(closed)return;
      ready=false;stop();refresh();
      pending.hidden=false;
      pending.textContent='无法显示原素材，请检查文件或编码';
    };
    media.src=clip.url;
    dialog.showModal();
    view.focus({preventScroll:true});
    fit();
    refresh(true);
    return {close,dirty};
  }
  return {open,at,apply,portion,split,progress,preset,reverse};
})();
