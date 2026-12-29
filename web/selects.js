// A source selection uses inclusive, zero-based frame indices. Convert both
// boundaries to integer microseconds before subtracting so adjoining cuts meet.
const clamp=(n,min,max)=>Math.max(min,Math.min(n,max));
const seconds=us=>Math.round(us/1000)/1000+' 秒';
const clock=ms=>String(Math.floor(ms/60000)).padStart(2,'0')+':'+
  String(Math.floor(ms/1000)%60).padStart(2,'0')+'.'+String(ms%1000).padStart(3,'0');
const positive=n=>Number.isFinite(n)&&n>0;
function timestamps(meta,limit){
  const edges=meta?.edges_us;
  if(!Array.isArray(edges)||edges.length<2||edges.length>60001||edges[0]!==0||
    (meta.frames!=null&&meta.frames!==edges.length-1)||!positive(meta.duration))return null;
  for(let i=1;i<edges.length;i++){
    if(!Number.isSafeInteger(edges[i])||edges[i]<=edges[i-1])return null;
  }
  // Containers may round to milliseconds. Never extend the last image
  // beyond what the browser can decode or accept a truncated frame table.
  const end=edges.at(-1);
  if(Math.abs(end-limit)>2000||Math.abs(end-meta.duration*1e6)>2000||edges.at(-2)>=limit)return null;
  const result=edges.slice();
  result[result.length-1]=Math.min(limit,end);
  return result;
}
function frameClock(video,meta,fps,extract){
  const width=video.videoWidth,height=video.videoHeight,decoded=Math.floor(video.duration*1e6+1e-6);
  if(video.error||!width||!height||!positive(video.duration))throw Error('浏览器无法读取有效的视频时长。');
  const native=positive(meta?.fps)&&meta.fps<=1000,rate=native?meta.fps:fps;
  const duration=native&&positive(meta.duration)?Math.min(meta.duration,video.duration):video.duration;
  let limit=Math.min(Math.round(duration*1e6),decoded);
  if(limit<1||(!extract&&limit<50000))throw Error('视频不足 0.05 秒，无法选取片段。');
  const edges=timestamps(meta,limit);
  let total=Math.max(1,Math.ceil(duration*rate-1e-6));
  if(edges){total=edges.length-1;limit=edges[total];}
  else if(native&&Number.isSafeInteger(meta.frames)&&meta.frames>0)total=Math.min(total,meta.frames);
  const variable=meta?.variable??edges?.some((t,i)=>Math.abs(t-i*limit/total)>2);
  const edge=i=>edges?edges[i]:i===0?0:i>=total?limit:Math.min(limit,Math.ceil(i/rate*1e6-1e-6));
  function at(us){
    if(us<=0)return 0;
    if(us>=limit)return total-1;
    let left=0,right=total;
    while(left+1<right){
      const mid=Math.floor((left+right)/2);
      if(edge(mid)<=us)left=mid;
      else right=mid;
    }
    return left;
  }
  return {width,height,decoded,native,rate,limit,edges,total,variable,edge,at};
}
function el(parent,tag,cls,text){
  const node=document.createElement(tag);
  if(cls)node.className='sl-'+cls;
  if(text!=null)node.textContent=text;
  parent.append(node);
  return node;
}
function button(parent,cls,label,action,title){
  const b=el(parent,'button',cls,label);
  b.type='button';
  if(title)b.title=b.ariaLabel=title;
  b.onclick=action;
  return b;
}
function release(video){
  video.pause();
  video.removeAttribute('src');
  video.load();
}
function waitFor(video,event,signal,timeout=12000){
  return new Promise((resolve,reject)=>{
    function finish(e){
      clearTimeout(timer);
      video.removeEventListener(event,finish);
      video.removeEventListener('error',finish);
      signal.removeEventListener('abort',finish);
      if(e?.type===event)resolve();
      else reject(Error('无法读取视频，请检查本机素材或视频格式。'));
    }
    const timer=timeout&&setTimeout(finish,timeout);
    video.addEventListener(event,finish);
    video.addEventListener('error',finish);
    signal.addEventListener('abort',finish);
  });
}

// A single silent decoder samples the filmstrip independently of playback.
async function filmstrip(host,url,duration,signal){
  const decoder=document.createElement('video');
  decoder.muted=decoder.playsInline=true;
  decoder.preload='auto';
  try{
    decoder.src=url;
    await waitFor(decoder,'loadedmetadata',signal);
    const count=clamp(Math.round(host.clientWidth/76),5,12);
    for(let i=0;i<count&&!signal.aborted;i++){
      decoder.currentTime=duration*(i+.5)/count;
      await waitFor(decoder,'seeked',signal);
      if(signal.aborted)return;
      const canvas=el(host,'canvas');
      const scale=Math.min(196/decoder.videoWidth,124/decoder.videoHeight);
      canvas.width=Math.max(1,Math.round(decoder.videoWidth*scale));
      canvas.height=Math.max(1,Math.round(decoder.videoHeight*scale));
      canvas.style.width=100/count+'%';
      canvas.getContext('2d').drawImage(decoder,0,0,canvas.width,canvas.height);
    }
  }catch{/* An unavailable thumbnail must not block a playable clip. */}
  finally{release(decoder);}
}

export function openSelects({asset,time=0,fps,source,submit,extract,selection,close}){
  const controller=new AbortController(),{signal}=controller;
  const queue=[];
  let ready=false,closed=false,busy=false,playing=false,looping=false,raf,drag,editing,request;
  let clockData,total,limit,index=0,first=0,last=0,adjusted=false;
  let reader,watchdog,slowTimer,previewError;
  // Half-open frame intervals use the same clock for the player, the
  // filmstrip, restored selections, imported clips and frame extraction.
  const edge=i=>clockData.edge(i),at=us=>clockData.at(us);
  function nearest(us){
    const i=at(us);
    return us-edge(i)<edge(i+1)-us?i:i+1;
  }
  const stamp=i=>clock(Math.round(edge(i)/1000));
  const length=range=>edge(range.last+1)-edge(range.first);
  const draft=()=>({first,last});
  const span=r=>'第 '+(r.first+1)+' – '+(r.last+1)+' 帧';
  const totalLength=()=>queue.reduce((sum,r)=>sum+length(r),0);
  const dialog=el(document.body,'dialog');
  dialog.id='selects';
  dialog.setAttribute('aria-labelledby','sl-title');
  const header=el(dialog,'header','header');
  el(header,'strong',null,'挑片段').id='sl-title';
  const name=el(header,'span','name',asset.name||'视频');
  name.title=name.textContent;
  const rateText=el(header,'span','rate','正在读取…');
  button(header,'close','×',dispose,'关闭挑片段');
  const body=el(dialog,'div','body');
  const left=el(body,'section','left-pane');
  const screen=button(left,'screen','',togglePlay,'播放或暂停预览');
  let video;
  const loading=el(screen,'span','loading','正在读取源视频…');
  const transport=el(left,'div','transport');
  const playback=el(transport,'div','playback');
  const prev=button(playback,'prev','|◀',()=>seek(index-1),'上一帧 · ←');
  const play=button(playback,'play','播放',togglePlay,'播放或暂停选段 · 空格');
  const next=button(playback,'next','▶|',()=>seek(index+1),'下一帧 · →');
  const loop=button(playback,'loop','循环',()=>{
    looping=!looping;
    loop.setAttribute('aria-pressed',String(looping));
  },'循环播放所选片段');
  loop.setAttribute('aria-pressed','false');
  const sound=button(playback,'sound','静音',()=>{
    video.muted=!video.muted;
    sound.textContent=video.muted?'静音':'有声';
    sound.setAttribute('aria-pressed',String(!video.muted));
  },'切换预览声音，不影响入轨原声');
  sound.setAttribute('aria-pressed','false');
  const frame=el(transport,'span','frame');
  const rail=el(left,'div','rail');
  const strip=el(rail,'div','strip');
  const film=el(strip,'div','film');
  film.setAttribute('aria-hidden','true');
  const before=el(strip,'div','before');
  const after=el(strip,'div','after');
  const range=el(strip,'div','range');
  const handleA=el(range,'span','left');
  const handleB=el(range,'span','right');
  handleA.title='拖动入点';
  handleB.title='拖动出点';
  const cursor=el(strip,'div','cursor');
  const slider=el(rail,'div','slider');
  const scrub=el(slider,'input','seek');
  scrub.type='range';scrub.step=scrub.min=1;
  scrub.ariaLabel='源视频帧号';
  scrub.oninput=()=>seek(scrub.valueAsNumber-1);
  const fields=el(left,'div','fields');
  function point(side,label,hotkey){
    const wrap=el(fields,'div','point');
    const b=button(wrap,side?'out':'in',label,()=>mark(side,index),'将当前帧设为'+label+' · '+hotkey);
    b.setAttribute('aria-keyshortcuts',hotkey);
    el(b,'kbd',null,hotkey);
    const input=el(wrap,'input',side?'last':'first');
    input.type='number';input.step=input.min=1;
    input.ariaLabel=label+'帧号（含）';
    input.oninput=()=>{
      adjusted=true;
      const n=input.valueAsNumber-1;
      if(Number.isInteger(n)&&n>=0&&n<total){
        if(side)last=n;else first=n;
        seek(n);
      }
      refresh();
    };
    return input;
  }
  const a=point(false,'入点','I'),b=point(true,'出点','O');
  const durationInfo=el(fields,'div','duration');
  const size=el(durationInfo,'strong','length');
  el(durationInfo,'span',null,'入点和出点均计入');
  const action=el(left,'div','actions');
  const reset=button(action,'reset','重置',()=>{resetPoints();seek(first);});
  const discard=button(action,'discard','取消修改',()=>{
    const original=editing;
    editing=null;
    points(original.first,original.last);
    seek(first);
    render(original,'edit');
  });
  const one=button(action,'one','本段入轨',()=>send([draft()]));
  const add=button(action,'add','加入清单',save);
  const right=el(body,'section','right-pane');
  const heading=el(right,'div','heading');
  el(heading,'strong',null,'片段清单');
  const count=el(heading,'span','count');
  const list=el(right,'div','list');
  const tools=el(list,'div','extract');
  const grabBar=el(tools,'div','grab-bar');
  const takeFirst=button(grabBar,'grab-first','取入点图',()=>send(null,'first'));
  const takeLast=button(grabBar,'grab-last','取出点图',()=>send(null,'last'));
  const follow=button(tools,'continue','从出点续拍',()=>send(null,'continue'));
  el(tools,'div','grab-hint','取帧加入画布。续拍只创建视频节点，不会自动运行。');
  tools.hidden=true;
  const summary=el(right,'div','summary');
  const recovery=el(dialog,'div','recovery');
  const status=el(recovery,'span','status');
  status.setAttribute('role','status');
  const stop=button(recovery,'stop','停止读取',()=>failed('已停止读取，点击重试可继续。'));
  const retry=button(recovery,'retry','重试',read);
  const error=el(dialog,'div','error');
  error.setAttribute('role','alert');
  const footer=el(dialog,'footer','footer');
  const hint=el(footer,'span','hint','← → 逐帧　 I / O 标记　 空格 播放');
  const buttons=el(footer,'div','buttons');
  button(buttons,'cancel','取消',dispose);
  const batch=button(buttons,'submit','整批入轨',()=>send(queue));

  function message(text=''){error.textContent=text;}
  function paintHead(us){
    const offset=100*clamp(us/limit,0,1)+'%';
    cursor.style.left=offset;
    slider.style.setProperty('--sl-offset',offset);
  }
  function cursorAt(i){
    index=clamp(i,0,total-1);
    frame.textContent='第 '+(index+1)+' / '+total+' 帧 · '+stamp(index);
    scrub.value=index+1;
    scrub.setAttribute('aria-valuetext',frame.textContent);
    paintHead(edge(index));
    prev.disabled=index===0;
    next.disabled=index===total-1;
  }
  function position(i){
    cursorAt(i);
    // Stay just inside a frame to survive fractional video time bases.
    const begin=edge(index),end=edge(index+1);
    video.currentTime=(begin+Math.min(200,(end-begin)/2))/1e6;
  }
  function pause(){
    playing=false;
    cancelAnimationFrame(raf);
    video.pause();
    play.textContent='播放';
    play.setAttribute('aria-pressed','false');
  }
  function seek(i){
    if(!ready||busy)return;
    adjusted=true;
    pause();
    position(i);
  }
  function tick(){
    if(!playing)return;
    const now=video.currentTime*1e6;
    if(video.ended||now>=edge(last+1)){
      if(!looping){seek(last);return;}
      position(first);
      if(video.paused)resume();
    }else{
      const current=at(now);
      if(current!==index)cursorAt(current);
      paintHead(now);
    }
    raf=requestAnimationFrame(tick);
  }
  async function resume(){
    const player=video;
    try{await player.play();}
    catch(e){
      if(player!==video||!playing||e.name==='AbortError')return;
      failed('无法播放预览，请重试或检查视频格式。');
    }
  }
  function togglePlay(){
    if(!ready||busy||first>last)return;
    adjusted=true;
    if(playing){seek(index);return;}
    position(index<first||index>=last?first:index);
    playing=true;
    play.textContent='暂停';
    play.setAttribute('aria-pressed','true');
    resume();
    raf=requestAnimationFrame(tick);
  }
  function points(x,y){
    first=x;last=y;
    a.value=x+1;b.value=y+1;
    refresh();
  }
  function mark(out,i){
    if(out)points(i<first?0:first,i);
    else points(i,i>last?total-1:last);
    seek(i);
  }
  function resetPoints(){
    points(0,total-1);
  }
  function refresh(){
    const valid=[a,b].every(input=>input.validity.valid&&input.value!=='');
    const us=length(draft()),sum=totalLength()+us-(editing?length(editing):0);
    const invalid=!valid?'请输入 1 至 '+total+' 之间的整数帧号。':
      first>last?'出点不能早于入点。':us<50000?'入轨片段至少需要 0.05 秒。':
      us>600e6?'入轨片段最长 600 秒，请缩短选段。':'';
    const full=!editing&&queue.length>=64;
    message(invalid||(full?'清单最多 64 段。':sum>600e6?'加入后将超过 600 秒，请缩短选段。':''));
    range.style.left=before.style.width=100*edge(first)/limit+'%';
    range.style.right=after.style.width=100*(limit-edge(last+1))/limit+'%';
    range.classList.toggle('sl-invalid',!!invalid);
    size.textContent=valid&&first<=last?(last-first+1)+' 帧 · '+seconds(us):'—';
    one.hidden=!!queue.length;
    one.disabled=!!invalid||busy||!ready||one.hidden;
    add.disabled=!!invalid||full||sum>600e6||busy||!ready;
    add.textContent=editing?'保存修改':'加入清单';
    discard.hidden=!editing;
    batch.disabled=!queue.length||!!editing||busy||!ready;
    play.disabled=screen.disabled=!valid||first>last;
    tools.hidden=!extract||!!queue.length;
    takeFirst.disabled=takeLast.disabled=follow.disabled=tools.hidden||!valid||first>last||busy;
    takeFirst.title='取第 '+(first+1)+' 帧到画布';
    takeLast.title='取第 '+(last+1)+' 帧到画布';
    follow.title='用第 '+(last+1)+' 帧新建视频生成节点';
  }

  // The native range still exposes a one-based frame number to keyboards
  // and assistive technology. Pointer distances are proportional to time.
  strip.onpointerdown=scrub.onpointerdown=e=>{
    if(!ready||busy||drag||e.button!==0)return;
    e.preventDefault();
    const side=e.target===handleA?'first':e.target===handleB?'last':null;
    const rect=strip.getBoundingClientRect();
    const control=e.currentTarget;
    drag={control,id:e.pointerId,side,rect,x:e.clientX,first,last,index};
    control.setPointerCapture(e.pointerId);
    if(control===scrub)scrub.focus({preventScroll:true});
    pause();
    dragTo(e);
  };
  function dragTo(e){
    if(!drag||e.pointerId!==drag.id)return;
    const {rect,side}=drag;
    if(!side)return seek(at((e.clientX-rect.left)*limit/rect.width));
    const delta=(e.clientX-drag.x)*limit/rect.width;
    if(side==='first')mark(false,clamp(nearest(edge(drag.first)+delta),0,last));
    else mark(true,clamp(nearest(edge(drag.last+1)+delta)-1,first,total-1));
  }
  function stopDrag(cancelled){
    if(!drag)return;
    const old=drag;
    drag=null;
    if(old.control.hasPointerCapture(old.id))old.control.releasePointerCapture(old.id);
    if(cancelled){points(old.first,old.last);seek(old.index);}
  }
  for(const control of [strip,scrub]){
    control.onpointermove=dragTo;
    control.onpointerup=e=>{if(e.pointerId===drag?.id){dragTo(e);stopDrag(false);}};
    control.onlostpointercapture=control.onpointercancel=()=>stopDrag(true);
  }

  function render(focus,control){
    list.replaceChildren();
    count.textContent=queue.length+' / 64';
    summary.textContent=queue.length?'合计 '+seconds(totalLength())+' · 按清单顺序入轨':'支持重复选取和重叠片段';
    if(!queue.length){
      const empty=el(list,'div','empty');
      el(empty,'strong',null,'从视频中挑选片段');
      el(empty,'span',null,'标记入点和出点，加入清单后可以调整顺序。只取一段时可直接入轨。');
      if(extract)list.append(tools);
    }
    let target;
    queue.forEach((r,i)=>{
      const row=el(list,'div','row');
      row.classList.toggle('sl-editing',r===editing);
      el(row,'span','number',String(i+1).padStart(2,'0'));
      const data=el(row,'div','row-data');
      el(data,'strong',null,span(r));
      el(data,'span',null,stamp(r.first)+' · '+seconds(length(r)));
      const tools=el(row,'div','row-tools');
      function move(dir){
        const to=i+dir;
        [queue[i],queue[to]]=[queue[to],queue[i]];
        render(r,dir<0?'up':'down');
      }
      button(tools,'up','↑',()=>move(-1),'上移第 '+(i+1)+' 段').disabled=i===0;
      button(tools,'down','↓',()=>move(1),'下移第 '+(i+1)+' 段').disabled=i===queue.length-1;
      button(tools,'edit',r===editing?'修改中':'修改',()=>{
        editing=r;
        points(r.first,r.last);seek(first);
        render();
        a.focus();a.select();
      });
      button(tools,'remove','删除',()=>{
        queue.splice(i,1);
        render(queue[i]||queue[i-1],'remove');
      });
      if(editing)for(const b of tools.children)b.disabled=true;
      if(focus===r)target=row;
    });
    refresh();
    target?.scrollIntoView({block:'nearest'});
    if(control&&target)(target.querySelector('.sl-'+control+':enabled')||target.querySelector('.sl-edit')).focus();
  }
  function save(){
    if(add.disabled||busy)return;
    const range=draft();
    if(editing)queue[queue.indexOf(editing)]=range;
    else queue.push(range);
    editing=null;
    render(range);
  }
  async function send(ranges,action){
    if(!ready||busy||closed||editing||drag)return;
    if(action?(!extract||queue.length||takeFirst.disabled):!ranges?.length)return;
    pause();
    request=new AbortController();
    retry.disabled=true;
    busy=body.inert=batch.disabled=true;
    message();
    const tip=hint.textContent;
    hint.textContent=action?'正在提取源画面…':'正在检查素材与时间线…';
    batch.textContent=action?'取帧中…':'入轨中…';
    try{
      let done;
      if(action){
        const index=action==='first'?first:last;
        position(index);
        const time=(edge(index)+edge(index+1))/2e6;
        const selection={first,last,start:edge(first)/1e6,end:edge(last+1)/1e6};
        done=await extract({index,time,selection,action,signal:request.signal,
          width:video.videoWidth,height:video.videoHeight});
      }else{
        const values=ranges.map(r=>({start:edge(r.first)/1e6,duration:length(r)/1e6}));
        done=await submit(values,request.signal);
      }
      request=null;
      if(closed)return;
      if(done)return dispose();
      message(action?'未提取画面，当前选段已保留。':'未能加入时间线，请检查剩余时长或片段数量。');
    }catch(e){
      if(!closed)message(e?.message||(action?'取帧失败，请重试。':'未能加入时间线，请重试。'));
    }finally{
      if(!closed){
        request=null;
        busy=body.inert=retry.disabled=false;
        batch.disabled=!queue.length||!ready;
        hint.textContent=tip;
        batch.textContent='整批入轨';
        if(previewError)failed(previewError);
      }
    }
  }
  function dispose(){
    if(closed)return;
    closed=true;
    pause();
    stopDrag(false);
    controller.abort();
    request?.abort();
    retire();
    dialog.close();
    dialog.remove();
    close?.();
  }
  dialog.onkeydown=e=>{
    e.stopPropagation();
    if(!ready||busy||e.ctrlKey||e.metaKey||e.altKey||e.isComposing)return;
    const key=e.key.toLowerCase();
    if(!['i','o','arrowleft','arrowright',' '].includes(key))return;
    e.preventDefault();
    if(drag)return;
    if(key.startsWith('arrow'))seek(index+(key==='arrowleft'?-1:1));
    else if(!e.repeat){
      if(key===' ')togglePlay();
      else mark(key==='o',index);
    }
  };
  dialog.onkeyup=e=>e.stopPropagation();
  dialog.oncancel=e=>{e.preventDefault();if(drag)stopDrag(true);else dispose();};
  dialog.onclose=dispose;
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden&&playing)seek(index);
  },{signal});
  // Do not treat old frame numbers as indices into a new clock. A temporary
  // loss of the index must never demote a precise selection to average FPS.
  function restore(next){
    const old=clockData;
    if(old&&(old.width!==next.width||old.height!==next.height||old.decoded!==next.decoded))
      throw Error('视频尺寸或时长已变化，无法确认原标记。请检查源视频后重试。');
    let warning='',cursor=index;
    const initial=!old||(!old.edges&&!adjusted&&!queue.length);
    if(old?.edges){
      if(next.edges&&(next.total!==old.total||old.edges.some((t,i)=>t!==next.edge(i))))
        throw Error('视频帧时间已变化。为保留原选段，请检查源视频后重试。');
      if(!next.edges)warning='暂时无法重读时间戳，已沿用此视频的原始帧表。';
      next=old;
    }else if(old&&!next.edges&&((old.native&&!next.native)||(next.native===old.native&&
      next.rate===old.rate&&next.total===old.total&&next.limit===old.limit))){
      // No upgrade. Leave even a partially typed frame number untouched.
      next=old;
    }else if(!initial){
      // An estimated mark can be upgraded only at the same timestamp (the
      // source index and FPS estimate can round a frame apart by 1 µs).
      const boundary=us=>{
        const i=next.at(us);
        return [i,i+1].find(k=>Math.abs(next.edge(k)-us)<=1);
      };
      const ranges=[...queue,draft()];
      const mapped=ranges.map(r=>({first:boundary(edge(r.first)),last:boundary(edge(r.last+1))-1}));
      const lengths=mapped.slice(0,-1).map(r=>next.edge(r.last+1)-next.edge(r.first));
      if(a.valueAsNumber!==first+1||b.valueAsNumber!==last+1||
         !mapped.every(r=>r.first>=0&&r.first<=r.last&&r.last<next.total)||
         lengths.some(us=>us<50000)||lengths.reduce((sum,n)=>sum+n,0)>600e6){
        warning='新帧表无法精确对应现有标记，仍按原估算时间剪辑。重新打开可使用新帧表。';
        next=old;
      }else{
        queue.forEach((range,i)=>Object.assign(range,mapped[i]));
        ({first,last}=mapped.at(-1));
        cursor=boundary(edge(index))??next.at(edge(index));
      }
    }
    clockData=next;
    ({total,limit}=next);
    const {native,rate,variable,edges}=next;
    const label=Number(rate.toFixed(3))+' fps';
    if(edges){
      rateText.textContent=variable?'变帧率 · 时间戳':'源视频 '+label;
      rateText.title='使用源视频逐帧时间戳，平均 '+label;
    }else{
      rateText.textContent=native?'源视频 '+label+' · 平均帧率估算':'项目帧率 '+label+' · 估算';
      rateText.title=native?'缺少可用时间戳，按源视频平均帧率定位。':'未读到源帧率，按项目帧率定位。';
    }
    scrub.max=a.max=b.max=total;
    a.disabled=b.disabled=body.inert=false;
    loading.hidden=stop.hidden=true;
    ready=true;
    if(initial){
      const start=Math.round(selection?.start*1e6),end=Math.round(selection?.end*1e6);
      if(Number.isSafeInteger(start)&&Number.isSafeInteger(end)&&start>=0&&start<limit&&end>start){
        points(at(start),at(end-1));
      }else resetPoints();
      cursor=at(Number.isFinite(time)?Math.round(time*1e6):0);
    }else if(old!==next)points(first,last);
    position(cursor);
    render();
    status.textContent=warning||(!edges?'暂时读不到逐帧时间戳，可按估算时间剪辑或重试。':'');
    retry.hidden=recovery.hidden=!status.textContent;
  }
  function clearTimers(){
    clearTimeout(watchdog);
    clearTimeout(slowTimer);
  }
  function retire(){
    clearTimers();
    reader?.abort();
    if(!video)return;
    video.onerror=null;
    release(video);
  }
  function failed(text){
    if(closed)return;
    // A separate decoder may already be uploading a frame or adding a cut.
    // Let that request settle. Retrying here must never replay an edit.
    if(busy){previewError=text;return;}
    pause();
    stopDrag(false);
    retire();
    ready=false;
    body.inert=one.disabled=add.disabled=batch.disabled=a.disabled=b.disabled=true;
    loading.textContent='预览已暂停';
    loading.hidden=recovery.hidden=retry.hidden=false;
    stop.hidden=true;
    if(!clockData)rateText.textContent='未读取';
    message();
    status.textContent=text+(clockData?' 选段和清单已保留。':'');
  }
  async function read(){
    if(closed||busy||drag)return;
    if(video)pause();
    retire();
    previewError=null;
    ready=false;
    body.inert=one.disabled=add.disabled=batch.disabled=a.disabled=b.disabled=true;
    loading.hidden=recovery.hidden=stop.hidden=false;
    loading.textContent='正在读取源视频…';
    retry.hidden=true;
    status.textContent='正在读取画面和逐帧时间戳…';
    message();
    // Replace the element as well as its listeners. Queued browser media
    // events from an abandoned load must not fail a later attempt.
    video?.remove();
    const player=video=el(screen,'video','video');
    player.muted=sound.getAttribute('aria-pressed')!=='true';
    player.playsInline=player.disablePictureInPicture=true;
    player.preload='auto';
    const attempt=reader=new AbortController();
    const active=()=>!closed&&reader===attempt&&!attempt.signal.aborted;
    player.onerror=()=>{if(active())failed('视频解码失败，请重试或检查本机素材。');};
    slowTimer=setTimeout(()=>{
      if(!active()||ready)return;
      status.textContent='读取较慢，可继续等待或重试。';
      retry.hidden=false;
    },4000);
    watchdog=setTimeout(()=>{
      if(active()&&!ready)failed('读取超时，请重试。');
    },45000);
    try{
      player.src=asset.url;
      const [meta]=await Promise.all([
        Promise.resolve().then(()=>active()?source(attempt.signal):null).catch(()=>null),
        waitFor(player,'loadeddata',attempt.signal,0)
      ]);
      if(!active())return;
      clearTimers();
      restore(frameClock(player,meta,fps,extract));
      film.replaceChildren();
      filmstrip(film,asset.url,limit/1e6,attempt.signal);
    }catch(e){if(active())failed(e.message);}
  }
  discard.hidden=true;
  dialog.showModal();
  read();
  return {close:dispose};
}
