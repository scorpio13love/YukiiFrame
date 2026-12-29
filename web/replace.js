// Non-destructive replacement shots share the main cut's frame grid. Only
// the picture changes. Keep the original cut, mix and upper layers intact.
globalThis.YukiiReplace=(()=>{
  'use strict';
  const nearest=n=>globalThis.YukiiTransitions.nearest(n);
  const clamp=(x,lo,hi)=>Math.min(hi,Math.max(lo,x));
  const small=n=>Number(n.toFixed(4));
  // An exact half frame can land on different sides of .5 when the same
  // boundary is computed as (at + duration) and as the next shot's at.
  function boundary(time,fps){
    const frame=time*fps,half=Math.floor(frame)+.5;
    return nearest(Math.abs(frame-half)<1e-8?half:frame);
  }
  function bounds(item,fps,items=[]){
    const until=item.at+item.duration;
    const adjacent=items.find(c=>c.id!==item.id&&Math.abs(c.at-until)<=1e-6);
    return {first:boundary(item.at,fps),end:boundary(adjacent?.at??until,fps)};
  }
  function validate(items){
    if(items.length>16)return '最多可放置 16 个替换镜头';
    let previous=0;
    for(const c of items.slice().sort((a,b)=>a.at-b.at)){
      if(!(c.at>=0&&c.duration>=1/60-1e-9&&c.at+c.duration<=600+1e-6))
        return '请在 10 分钟内选择至少一帧';
      if(c.at+1e-6<previous)return '替换镜头不能重叠，请调整区间或选中已有镜头更换素材';
      previous=c.at+c.duration;
      if(c.kind==='video'){
        const speed=c.speed??1,start=c.start??0;
        if(!(start>=0&&start<=86400&&speed>=.25&&speed<=4&&start+c.duration*speed<=c.sourceDuration+1e-6))
          return '视频长度不足，请缩短替换区间或降低播放速度';
      }
      if([c.fadeIn??0,c.fadeOut??0].some(v=>!(v>=0&&v<=c.duration)))
        return '淡入淡出不能长于替换镜头';
    }
    return '';
  }
  function trim(c,side,delta,fps){
    // Snap the moving edge only. Preserve the opposite edge and source
    // time even if the project frame rate was changed after insertion.
    const end=c.at+c.duration, speed=c.speed??1, video=c.kind==='video';
    const tick=1/fps;
    const ceil=t=>Math.ceil(t*fps-1e-8);
    const floor=t=>Math.floor(t*fps+1e-8);
    if(side==='left'){
      const lower=ceil(video?Math.max(0,c.at-c.start/speed):0);
      const upper=floor(Math.min(end-tick,video?c.at+(86400-c.start)/speed:600));
      if(lower>upper)return {duration:c.duration};
      const at=clamp(nearest((c.at+delta)*fps),lower,upper)/fps;
      const edit={at,duration:end-at};
      if(video)edit.start=Math.max(0,c.start+(at-c.at)*speed);
      return edit;
    }
    const lower=ceil(c.at+tick);
    const upper=floor(video?Math.min(600,c.at+(c.sourceDuration-c.start)/speed):600);
    if(lower>upper)return {duration:c.duration};
    return {duration:clamp(nearest((end+delta)*fps),lower,upper)/fps-c.at};
  }
  function plan({first,end,fps,seconds,start=0,stretch=false}){
    if(!Number.isInteger(first)||first<0||!Number.isInteger(end)||end<=first)
      throw Error('请输入有效的入点和出点，出点包含在区间内');
    const duration=(end-first)/fps;
    const result={at:first/fps,duration};
    if(seconds==null)return result;
    if(!(start>=0&&start<seconds&&start<=86400))throw Error('源入点须在视频时长内');
    const ratio=(seconds-start)/duration;
    const speed=stretch?clamp(ratio,.25,4):1;
    if(stretch&&Math.abs(speed-ratio)>1e-6)
      throw Error('自动变速须在 0.25× 至 4× 之间，请调整入点或区间');
    if(start+duration*speed>seconds+1e-6)
      throw Error('视频不足以覆盖区间，请选「变速铺满」或缩短区间');
    return {...result,start,speed,sourceDuration:seconds};
  }
  function open({asset,origin,target,sequence,frames,index,prepare,apply,close}){
    const {fps,width,height,workArea,cutaways=[]}=sequence;
    const video=asset.kind==='video';
    const sourceFrame=origin?nearest(origin.index*fps/origin.fps):-1;
    const fromSource=sourceFrame>=0&&sourceFrame<frames;
    const original={...sequence};
    for(const key of ['workArea','cutaways','overlays','captions','captionsHidden'])delete original[key];
    const dialog=document.createElement('dialog');
    dialog.className='replace-shot';
    dialog.setAttribute('aria-label','替换镜头');
    dialog.innerHTML=`
      <header><strong>替换镜头</strong><span></span><button class="rs-close" aria-label="关闭替换镜头">×</button></header>
      <div class="rs-pair">
        <figure><div class="rs-view"><img alt="主轨原画面" hidden><small role="status">正在读取原画面…</small></div>
          <figcaption>主轨原画面 <span class="rs-pos"></span></figcaption></figure>
        <figure><div class="rs-view rs-candidate"></div>
          <figcaption>替换素材 <span class="rs-offset"></span></figcaption></figure>
      </div>
      <input type="range" class="rs-scrub" min="0" max="0" value="0" aria-label="逐帧对照" disabled>
      <div class="rs-presets">
        <button class="rs-range">标记区间</button><button class="rs-origin">从取帧位置</button>
        <button class="rs-playhead">从播放头</button><button class="rs-existing">原镜头区间</button>
      </div>
      <div class="rs-fields">
        <label>入点帧<input type="number" min="1" step="1" class="rs-first" required></label>
        <label>出点帧（包含）<input type="number" min="1" step="1" class="rs-last" required></label>
        <label>素材入点（秒）<input type="number" min="0" step="any" class="rs-start" value="0"></label>
        <label>视频时长<select class="rs-mode"><option value="trim">原速截取</option><option value="stretch">变速铺满</option></select></label>
        <label>画面适配<select class="rs-fit"><option value="cover">裁剪填充</option><option value="contain">完整画面</option></select></label>
      </div>
      <div class="rs-summary" role="status"></div>
      <footer><small>保留主轨声音、画中画和字幕，可随时切回原片。</small>
        <button class="rs-apply" disabled>应用替换</button></footer>`;
    const $=s=>dialog.querySelector('.'+s);
    const first=$('rs-first'),last=$('rs-last'),start=$('rs-start'),mode=$('rs-mode'),fit=$('rs-fit');
    const badge=$('rs-summary'),save=$('rs-apply'),scrub=$('rs-scrub');
    const image=dialog.querySelector('img'),status=dialog.querySelector('[role=status]');
    const media=document.createElement(video?'video':'img');
    if(video){media.muted=true;media.playsInline=true;media.preload='auto';}
    else media.alt='替换素材';
    dialog.querySelector('header span').textContent=asset.name||'';
    $('rs-candidate').append(media);
    first.max=last.max=frames;
    if(target?.fit)fit.value=target.fit;
    if(!video)start.parentElement.hidden=mode.parentElement.hidden=true;
    $('rs-range').hidden=!workArea;
    $('rs-origin').hidden=!fromSource;
    $('rs-existing').hidden=!target;
    if(fromSource)$('rs-origin').textContent='从取帧位置 · 第 '+(sourceFrame+1)+' 帧';
    for(const panel of dialog.querySelectorAll('.rs-view')){
      panel.style.aspectRatio=width+'/'+height;
      panel.style.maxWidth='min('+(39*width/height)+'vh, '+(348*width/height)+'px)';
    }
    const inputs=dialog.querySelectorAll('.rs-presets button,.rs-fields input,.rs-fields select');
    for(const el of inputs)el.disabled=true;
    badge.textContent='正在读取替换素材…';
    let seconds,ready=false,closed=false,request,timeout,url,loaded=-1,draft,previous;
    const deadline=setTimeout(()=>fail('读取素材超时，请检查本机服务或更换素材'),15000);
    function finish(){
      if(closed)return;
      closed=true;
      clearTimeout(deadline);clearTimeout(timeout);request?.abort();
      if(url)URL.revokeObjectURL(url);
      media.onload=media.onloadeddata=media.onerror=null;
      media.removeAttribute('src');
      if(video)media.load();
      dialog.close();dialog.remove();close();
    }
    function compare(){
      if(!draft||closed)return;
      const step=Number(scrub.value),frame=nearest(draft.at*fps)+step;
      $('rs-pos').textContent='第 '+(frame+1)+' 帧';
      media.style.objectFit=fit.value;
      if(video){
        const t=draft.start+step*draft.speed/fps;
        media.currentTime=Math.min(t,Math.max(0,seconds-.001));
        $('rs-offset').textContent=small(t)+' 秒';
      }
      if(frame===loaded)return;
      loaded=frame;
      clearTimeout(timeout);request?.abort();
      status.hidden=false;image.hidden=true;
      status.textContent='正在读取原画面…';
      const {signal}=request=new AbortController();
      timeout=setTimeout(async()=>{
        try{
          const png=await globalThis.YukiiComposite.frame(original,frame,prepare,signal);
          if(signal.aborted)return;
          if(url)URL.revokeObjectURL(url);
          image.src=url=URL.createObjectURL(png);
          await image.decode();
          if(signal.aborted)return;
          image.hidden=false;status.hidden=true;
        }catch(error){
          if(!signal.aborted){status.textContent=error.message||'原画面预览不可用';loaded=-1;}
        }
      },160);
    }
    function fail(message){
      draft=null;save.disabled=scrub.disabled=true;
      clearTimeout(deadline);clearTimeout(timeout);request?.abort();
      loaded=-1;image.hidden=true;
      status.hidden=false;status.textContent='选择有效的替换区间后对照原片';
      badge.classList.add('rs-error');badge.textContent=message;
    }
    function refresh(){
      if(!ready)return;
      try{
        const a=first.valueAsNumber-1,b=last.valueAsNumber;
        if(a>=frames||b>frames)throw Error('区间超出成片的 '+frames+' 帧，请重新选择起止帧');
        const values=plan({first:a,end:b,fps,seconds,start:start.valueAsNumber,stretch:mode.value==='stretch'});
        values.fit=fit.value;
        previous=target||cutaways.find(c=>{
          const span=bounds(c,fps,cutaways);
          return span.first===a&&span.end===b;
        });
        for(const key of ['fadeIn','fadeOut'])if(previous?.[key])values[key]=Math.min(previous[key],values.duration);
        const problem=validate([...cutaways.filter(c=>c.id!==previous?.id),{...values,kind:asset.kind}]);
        if(problem)throw Error(problem);
        draft=values;
        save.disabled=scrub.disabled=false;
        save.textContent=previous?'更新替换镜头':'应用替换';
        badge.classList.remove('rs-error');
        badge.textContent=(previous?'更换已有镜头 · ':'')+(b-a)+' 帧 · '+small(values.duration)+' 秒'+
          (video?' · '+small(values.speed)+'×':'')+(origin?.overlays||origin?.captions?'　取帧时保留了图层，请留意重复叠加。':'');
        scrub.max=b-a-1;
        scrub.value=0;
        compare();
      }catch(error){fail(error.message);}
    }
    function choose(a,b){
      if(video&&ready&&!b)start.value='0';
      const length=video&&ready?Math.max(1,Math.floor(seconds*fps+1e-6)):3*fps;
      first.value=a+1;
      last.value=b??Math.min(a+length,frames);
      if(video&&ready)mode.value=(+last.value-first.valueAsNumber+1)/fps>seconds-start.valueAsNumber+1e-6?'stretch':'trim';
      refresh();
    }
    $('rs-range').onclick=()=>choose(workArea.first,workArea.end);
    $('rs-origin').onclick=()=>choose(sourceFrame);
    $('rs-playhead').onclick=()=>choose(index);
    $('rs-existing').onclick=()=>{
      const span=bounds(target,fps,cutaways);
      choose(span.first,span.end);
    };
    $('rs-close').onclick=finish;
    dialog.oncancel=e=>{e.preventDefault();finish();};
    for(const field of [first,last,start,fit,mode])field.oninput=refresh;
    scrub.oninput=compare;
    save.onclick=()=>{
      if(!draft||closed)return;
      try{apply(draft,previous);finish();}
      catch(error){fail(error.message);}
    };
    function initialize(){
      if(ready||closed)return;
      clearTimeout(deadline);
      if(video){
        seconds=media.duration;
        if(!media.videoWidth||!media.videoHeight)return fail('素材没有可解码的视频画面，请更换素材');
        if(!Number.isFinite(seconds)||seconds<=0)return fail('无法读取视频长度，请检查素材');
      }
      ready=true;
      for(const el of inputs)el.disabled=false;
      if(target)$('rs-existing').click();
      else if(workArea)$('rs-range').click();
      else if(fromSource)$('rs-origin').click();
      else $('rs-playhead').click();
    }
    document.body.append(dialog);
    dialog.showModal();
    media.onerror=()=>{
      ready=false;
      for(const el of inputs)el.disabled=true;
      fail('无法解码素材，请关闭后更换镜头');
    };
    if(video)media.onloadeddata=initialize;
    else media.onload=initialize;
    media.src=asset.url;
    return {close:finish};
  }
  return {open,validate,trim,plan,bounds,boundary};
})();
