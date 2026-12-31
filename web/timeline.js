// A separate decoder keeps the preview playhead and its output framing intact.
window.YukiiFrames={
  capture(url,time=Infinity,{start=0,end=Infinity,signal}={}){
    return new Promise((resolve,reject)=>{
      if(!url||!Number.isFinite(start)||start<0||!(end>start)||
          (!Number.isFinite(time)&&time!==Infinity))throw Error('视频取帧区间无效');
      const probe=document.createElement('video');
      let finished=false,encoding=false,position;
      const timer=setTimeout(()=>finish(Error('视频取帧超时，请检查素材后重试')),15000);
      const abort=()=>finish(new DOMException('已取消取帧','AbortError'));
      function finish(error,blob){
        if(finished)return;
        finished=true;
        clearTimeout(timer);
        signal?.removeEventListener('abort',abort);
        probe.onloadedmetadata=probe.onloadeddata=probe.onseeked=probe.onerror=null;
        const width=probe.videoWidth,height=probe.videoHeight;
        probe.removeAttribute('src');
        probe.load();
        if(error)reject(error);
        else resolve({blob,time:position,width,height});
      }
      if(signal?.aborted)return abort();
      signal?.addEventListener('abort',abort,{once:true});
      probe.preload='auto';
      probe.muted=true;
      probe.playsInline=true;
      probe.onerror=()=>finish(Error('无法解码视频，请检查文件和编码格式'));
      probe.onloadedmetadata=()=>{
        const stop=Math.min(end,probe.duration);
        if(!probe.videoWidth||!probe.videoHeight)return finish(Error('素材不含可解码的视频画面'));
        if(!Number.isFinite(stop)||stop<=start)return finish(Error('视频取帧区间超出源素材'));
        // Out-points are exclusive, including at a cut between adjacent clips.
        position=Math.max(start,Math.min(time,stop-.001));
        try{probe.currentTime=position;}
        catch{finish(Error('无法定位视频帧'));}
      };
      probe.onloadeddata=probe.onseeked=()=>{
        if(finished||encoding||position==null||probe.seeking||probe.readyState<2)return;
        encoding=true;
        try{
          const canvas=document.createElement('canvas');
          canvas.width=probe.videoWidth;
          canvas.height=probe.videoHeight;
          canvas.getContext('2d').drawImage(probe,0,0);
          canvas.toBlob(blob=>blob?finish(null,blob):finish(Error('无法生成 PNG 图片')),'image/png');
        }catch{finish(Error('无法读取视频原始画面'));}
      };
      probe.src=url;
    });
  }
};

// Match source time, not the timeline placement or the shot's presentation.
// Edits such as framing and volume survive reusing a matching tail.
window.YukiiJoinMatches=function(clip,source,start,end){
  if(clip?.kind!=='video'||source?.kind!=='video'||typeof source.url!=='string'||!source.url.trim()||
     clip.url!==source.url||(clip.assetId!=null&&source.id!=null&&clip.assetId!==source.id)||
     (clip.speed!==undefined&&clip.speed!==1))return false;
  const at=clip.start??0,us=n=>Math.round(n*1e6);
  return [at,start,end,clip.duration].every(Number.isFinite)&&at>=0&&start>=0&&start<=86400&&
    end>start&&end<=87000&&clip.duration>0&&us(at)===us(start)&&us(at+clip.duration)===us(end);
};

// Local sequence editor. Data passed to the owner is always a detached snapshot.
window.createTimeline = function createTimeline(options) {
  'use strict';
  const {host, change, notify}=options;
  const limit = 600;
  const presets = [[1280,720], [720,1280], [1080,1080], [1920,1080], [1080,1920], [3840,2160]];
  const icons = {
    play: 'M7 4l12 8-12 8Z', pause: 'M8 5v14M16 5v14', first: 'M5 5v14M18 5L8 12l10 7Z',
    prevFrame: 'M5 5v14M17 6l-6 6 6 6', nextFrame: 'M19 5v14M7 6l6 6-6 6',
    close: 'M5 9l7 7 7-7', left: 'M15 6l-6 6 6 6', right: 'M9 6l6 6-6 6',
    delete: 'M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7M14 10v7',
    expand: 'M3 9V4h6m6 0h6v5m0 6v5h-6m-6 0H3v-5',
    split: 'M6 4v6h12V4M6 20v-6h12v6M3 12h18',
    zoomIn: 'M5 12h14M12 5v14', zoomOut:'M5 12h14',
    zoomFit:'M3 5v14M21 5v14M6 12h12m-3-3 3 3-3 3m-6-6-3 3 3 3',
    video: 'M3 6h12v12H3zM15 10l6-3v10l-6-3',
    audio: 'M9 17V6l11-2v11M9 17a3 3 0 1 1-3-3h3M20 15a3 3 0 1 1-3-3h3',
    export: 'M4 14v6h16v-6M12 16V3L7 8m5-5 5 5'
  };
  function icon(key) {
    return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="'+icons[key]+'"/></svg>';
  }
  function button(key, title) {
    return '<button type="button" data-action="'+key+'" title="'+title+'" aria-label="'+title+'">'+icon(key)+'</button>';
  }
  host.hidden=true;
  host.tabIndex=-1;
  host.innerHTML = [
    '<div class="tl-top"><strong>时间线</strong><div class="tl-transport">',
    button('first','回到开头'),button('prevFrame','上一帧'),button('play','播放'),button('nextFrame','下一帧'),
    '</div><button type="button" class="tl-timecode" title="跳转、书签和本机帧链接 (G)" aria-haspopup="dialog">',
    '<time></time><span class="tl-counter"></span></button>',
    '<span class="tl-range-tools"></span><span class="tl-space"></span>',
    '<div class="tl-zoom" role="group" aria-label="轨道缩放">',
    button('zoomOut','缩小轨道'),button('zoomFit','适应全片'),button('zoomIn','放大轨道'),'</div>',
    '<select aria-label="输出尺寸" class="tl-size"></select>',
    '<select aria-label="输出帧率" class="tl-fps"></select>',
    '<a class="tl-download" download hidden>下载 MP4</a>',
    '<button data-action="export" class="tl-export">'+icon('export')+'导出 MP4</button>',
    button('close','收起时间线'),'</div>',
    '<div class="tl-work"><div class="tl-screen" tabindex="0" aria-label="成片预览">',
    '<div class="tl-frame"><span>成片预览</span>',
    '<canvas class="tl-caption-overlay" hidden></canvas></div>',
    '<div class="tl-monitor"><strong>预览</strong><span></span></div>',button('expand','全屏预览'),'</div>',
    '<div class="tl-board"><div class="tl-caption-tools" hidden>',
    '<button data-action="conform" hidden aria-haspopup="dialog" title="逐项核对画布版本与剪辑，选择要同步的片段"></button>',
    '<button data-action="compareExports" hidden aria-haspopup="dialog" title="并排或逐帧对照两版已导出的成片">成片对照</button>',
    '<button data-action="addCutaway" hidden title="替换区间内的画面，保留原片声音、画中画和字幕">替换镜头</button>',
    '<button data-action="addOverlay" hidden title="在播放头叠加图片或静音视频">+ 画中画</button>',
    '<button data-action="videoTracks" title="管理多条视频轨，设置显示、静音和锁定">视频轨</button>',
    '<button data-action="addCaption" title="在播放头添加字幕">+ 字幕</button>',
    '<button data-action="retime" hidden aria-haspopup="dialog" title="批量调整字幕时间，可同步主轨镜头并试播">字幕校时</button>',
    '<button data-action="importSrt">导入 SRT</button><input class="tl-srt-input" type="file" accept=".srt" hidden>',
    '<button data-action="exportSrt">导出 SRT</button>',
    '<button data-action="toggleCaptions" title="同时控制预览与 MP4 中的字幕" hidden></button>',
    '<span class="tl-caption-info"></span></div>',
    '<div class="tl-trackview"><div class="tl-keys"></div>',
    '<div class="tl-scroll" tabindex="0" role="group" aria-label="时间线轨道"',
    ' aria-keyshortcuts="ArrowLeft ArrowRight Shift+ArrowLeft Shift+ArrowRight"><div class="tl-strip">',
    '<div class="tl-ruler" title="拖动定位"></div><div class="tl-captions" hidden></div>',
    '<div class="tl-overlay-track" role="group" aria-label="画中画轨道" hidden></div>',
    '<div class="tl-cutaway-track" role="group" aria-label="替换镜头轨道" hidden></div><div class="tl-visual" role="group" aria-label="画面轨道"></div>',
    '<div class="tl-audio" role="group" aria-label="音频轨道"></div><div class="tl-head"></div></div></div></div></div>',
    '<div class="tl-props"></div></div>'
  ].join('');
  const $ = selector=>host.querySelector(selector);
  const action = name=>$('[data-action="'+name+'"]');
  const scroller=$('.tl-scroll'), strip=$('.tl-strip'), screen=$('.tl-screen');
  const keys=$('.tl-keys'),fitButton=action('zoomFit');
  let fitAll=false;
  function scrollKeys(){
    keys.style.setProperty('--dy',-scroller.scrollTop+'px');
  }
  scroller.addEventListener('scroll',scrollKeys,{passive:true});
  function trackKeys(tracks){
    keys.replaceChildren();
    if(!keys.clientWidth)return;
    const rows=tracks.filter(([track])=>!track.hidden).map(([track,name])=>({
      name,top:track.offsetTop,height:track.offsetHeight,className:track.classList[0]
    }));
    for(const row of rows){
      if(row.className==='tl-overlay-track'){
        const lanes=videoRows();
        lanes.forEach((lane,i)=>{
          const label=append(keys,'button','vt-key','V'+(i+2));
          label.style.top=row.top+36*(lanes.length-1-i)+'px';
          label.title=(lane.name||'视频轨 '+(i+2))+(lane.locked?' · 已锁定':'')+
            (lane.hidden?' · 已隐藏':'')+(lane.muted===false?' · 原声':' · 静音');
          label.classList.toggle('vt-muted',!!lane.hidden);
          label.classList.toggle('vt-locked',!!lane.locked);
          label.onclick=()=>manageVideo(i);
        });
        continue;
      }
      const label=append(keys,'span',row.className+'-key',row.name);
      label.style.top=row.top+'px';
      label.style.height=row.height+'px';
    }
    scrollKeys();
  }
  let previews;
  const transitions=window.YukiiTransitions;
  const camera=window.YukiiCamera;
  let cameraEditor;
  const inspector=$('.tl-props'), download=$('.tl-download');
  const size=$('.tl-size'), fps=$('.tl-fps'), play=action('play'), out=action('export');
  const prevFrame=action('prevFrame'), nextFrame=action('nextFrame'), counter=$('.tl-counter');
  const captions=window.YukiiCaptions, overlay=$('.tl-caption-overlay'), lane=$('.tl-captions');
  $('.tl-caption-tools').hidden=!captions;
  const clone = value=>structuredClone(value);
  // The renderer accepts microseconds. Do not round the result of dividing
  // by a speed such as 3 until mapping a timeline boundary back to the source.
  const round = n=>Math.round(n*1e6)/1e6;
  const displayTime = n=>Math.round(n*1000)/1000;
  const clamp = (x,low,high)=>Math.min(high,Math.max(low,x));
  function append(parent, tag, className, text=''){
    const el=document.createElement(tag);
    el.className=className;
    el.textContent=text;
    parent.append(el);
    return el;
  }
  const voices=new Map();
  const voiceURLs=new WeakMap();
  let data, selected, cursor=0, zoom=1, scale=50, dragging, generation=0, exporting=false;
  let projectKey, exportEpoch=0, checkpoint;
  let captureTask, refreshCapture;
  let pendingBatch, pendingAdds, addController;
  let playing=false, looping=false, startTime=0, raf, composition, takeReview, usageReview;
  let captionEdit, drawnCaption, retimeDialog, importTicket=0;
  const cues=()=>data.captions||[];
  const overlays=()=>data.overlays||[];
  const cutaways=()=>data.cutaways||[];
  const isCutaway=c=>!!c&&cutaways().includes(c);
  const cutawayEnd=()=>Math.max(0,...cutaways().map(c=>c.at+c.duration));
  const isOverlay=c=>!!c&&overlays().includes(c);
  const absolute=c=>c.kind==='audio'||isOverlay(c)||isCutaway(c);
  const overlayEnd=()=>Math.max(0,...overlays().map(c=>round(c.at+c.duration)));
  const captionEnd=()=>cues().at(-1)?.end||0;
  const timing=()=>transitions.measure(data.clips,data.fps);
  const total=()=>round(timing().duration);
  const frameCount=()=>timing().frames;
  // A frame boundary stored in microseconds may fall up to 0.5 µs early.
  const frameIndex=count=>Math.min(count-1,Math.floor((cursor+.5e-6)*data.fps));
  const at=index=>round(timing().spans[index]?.start??total());
  const until=index=>round(timing().spans[index].end);
  const middle=index=>transitions.midpoint(timing().spans,index,data.fps);
  const minDuration=c=>absolute(c) ? .05 :
    round(.05+transitions.overlap(c)+transitions.overlap(data.clips[data.clips.indexOf(c)+1]));
  const activeList=()=>selected?.kind==='audio'?data.audio:data.clips;
  // The main track ripples. Keep contiguous runs together without creating
  // nested media or changing source references, transitions or clip timing.
  let rangeAnchor=null;
  function blockAt(index){
    const list=data.clips,group=list[index]?.editGroup;
    let first=index,last=index;
    if(typeof group==='string'&&group){
      while(first>0&&list[first-1].editGroup===group)first--;
      while(last+1<list.length&&list[last+1].editGroup===group)last++;
    }
    return {first,last};
  }
  function editRange(index){
    const block=blockAt(index);
    const other=data.clips.indexOf(rangeAnchor);
    if(other<0||other===index)return block;
    const edge=blockAt(other);
    return {first:Math.min(edge.first,block.first),last:Math.max(edge.last,block.last)};
  }
  function markBlocks(){
    const index=data.clips.indexOf(selected),{first,last}=editRange(index);
    const buttons=$('.tl-visual').querySelectorAll('.tl-clip');
    buttons.forEach((btn,i)=>{
      const adjacent=blockAt(i);
      btn.classList.toggle('tl-linked',adjacent.first!==adjacent.last);
      btn.classList.toggle('tl-in-range',index>=0&&first!==last&&i>=first&&i<=last);
    });
  }
  function joinControls(heading,index){
    if(data.clips.length<2)return;
    const {first,last}=editRange(index),block=blockAt(index);
    const grouped=block.first===first&&block.last===last&&last>first;
    const join=append(heading,'button','tl-join',grouped?'解组':first===last?'组合相邻':'组合 '+(last-first+1)+' 段');
    join.title=grouped?'解除组合，保留所有片段':'Shift 点击另一片段可连选。单选时与后一段组合，片尾与前一段组合';
    join.onclick=()=>{
      let a=first,b=last;
      if(a===b){
        if(b+1<data.clips.length)b=blockAt(b+1).last;
        else a=blockAt(a-1).first;
      }
      const key=crypto.randomUUID();
      for(const item of data.clips.slice(a,b+1)){
        if(grouped)delete item.editGroup;
        else item.editGroup=key;
      }
      commit();
    };
  }
  const maxEnd=()=>Math.max(total(),captionEnd(),overlayEnd(),cutawayEnd(),...data.audio.map(c=>round(c.at+c.duration)));
  const fitOf=clip=>['cover','blur'].includes(clip?.fit)?clip.fit:'contain';
  const areaTools=window.YukiiWorkArea?.create({
    host,toolbar:$('.tl-range-tools'),strip,scroller,notify,
    commit(area,index){
      if(!captionsReady()||dragging)return;
      if(area)data.workArea={first:area.first,end:area.end};
      else delete data.workArea;
      commit(index==null?cursor:round(index/data.fps));
      revealCursor();
    },
    seek(index){stop();seek(round(index/data.fps));revealCursor();},
    play(){
      if(looping)return stop();
      if(!data.workArea||!captionsReady())return;
      stop();
      cursor=data.workArea.first/data.fps;
      looping=true;
      playPause();
    },
    exportArea:()=>exportMovie(true),frame:compositeFrame
  });
  function busyTools(){areaTools?.busy(exporting,!!composition);}
  function revealCursor(){
    const pos=cursor*scale;
    if(pos<scroller.scrollLeft||pos>scroller.scrollLeft+scroller.clientWidth-10)
      scroller.scrollLeft=Math.max(0,pos-scroller.clientWidth/2);
  }
  function compositeFrame(){
    if(!frameCount()||composition||!captionsReady()||dragging)return;
    if(!window.YukiiComposite)return notify('请刷新页面后重试成片取帧');
    stop();
    const snapshot=clone(data);
    delete snapshot.workArea;
    composition=window.YukiiComposite.open({
      snapshot,index:frameIndex(frameCount()),prepare:options.beforeExport,
      onFrame:options.onFrame,close(){composition=null;busyTools();}
    });
    busyTools();
  }
  // Ranges stay on the timeline clock across ripple edits. A new frame rate
  // changes their indices, but should preserve the selected time interval.
  function fitWorkArea(){
    const area=data.workArea;
    if(!area)return;
    const frames=frameCount(), prior=checkpoint?.fps||data.fps;
    const toFrame=index=>transitions.nearest(index*data.fps/prior);
    const first=prior!==data.fps&&frames?Math.min(frames-1,toFrame(area.first)):toFrame(area.first);
    if(first>=frames){delete data.workArea;return;}
    data.workArea={first,end:clamp(toFrame(area.end),first+1,frames)};
  }
  const speedOf=c=>c.kind!=='image'&&Number.isFinite(c.speed)&&c.speed>=.25&&c.speed<=4?c.speed:1;
  const sourceTime=(c,elapsed)=>round(c.start+elapsed*speedOf(c));
  const sourceEnd=c=>sourceTime(c,c.duration);
  // Fades are measured on the edited timeline, independent of source speed.
  function gainAt(c,elapsed){
    return Math.max(0,Math.min(1,c.fadeIn?elapsed/c.fadeIn:1,
      c.fadeOut?(c.duration-elapsed)/c.fadeOut:1));
  }
  function fitFades(c){
    const sum=(c.fadeIn||0)+(c.fadeOut||0);
    if(sum<=c.duration)return;
    if(c.fadeIn)c.fadeIn=c.fadeOut?c.duration*c.fadeIn/sum:c.duration;
    if(c.fadeOut)c.fadeOut=c.duration-(c.fadeIn||0);
  }
  const level=(c,gain)=>c.muted?0:(c.volume??1)*gain;
  function playbackTime(c,elapsed){
    const end=Math.min(sourceEnd(c),c.sourceDuration??Infinity);
    return Math.max(c.start,Math.min(sourceTime(c,elapsed),end-.001));
  }
  function clock(t){
    const cs=Math.round(t*100);
    return [Math.floor(cs/6000),Math.floor(cs/100)%60,cs%100].map(v=>String(v).padStart(2,'0')).join(':');
  }
  const rolling=()=>playing&&!(looping&&data.workArea?.end-data.workArea?.first===1);
  function pauseMedia(){
    primary.video.pause();
    cutawayView?.pause();
    layers?.pause();
    incoming?.video.pause();
    voices.forEach(el=>el.pause());
  }
  function stop(){
    cancelAnimationFrame(raf);
    looping=false;
    if(data&&!takeReview)areaTools?.update(frameIndex(frameCount()),false);
    playing=false;
    pauseMedia();
    if(incoming?.box.hidden)discardIncoming();
    play.innerHTML=icon('play');
    play.title=play.ariaLabel='播放';
  }
  function mediaError(){
    if(host.hidden&&!takeReview)return;
    stop();
    if(takeReview)return takeReview.error();
    notify('无法预览该媒体，请检查文件与浏览器支持的编码');
  }
  function createLayer(){
    const box=append($('.tl-frame'),'div','tl-picture');
    const image=append(box,'img',''),video=append(box,'video','');
    image.alt='画面预览';
    video.playsInline=true;
    video.preload='auto';
    image.hidden=video.hidden=true;
    image.onerror=video.onerror=mediaError;
    const layer={box,image,video};
    image.onload=video.onloadeddata=video.onseeked=()=>paintBackdrop(layer,true);
    return layer;
  }
  // Sample the same decoded frame as the foreground. A small canvas keeps
  // the blur independent of the source resolution and needs no extra player.
  function paintBackdrop(layer,force=false){
    const {box,image,video,clip}=layer;
    if(box.hidden||fitOf(clip)!=='blur')return;
    const media=clip.kind==='video'?video:image;
    const w=media===video?video.videoWidth:image.naturalWidth;
    const h=media===video?video.videoHeight:image.naturalHeight;
    if(!w||!h||(media===video?video.readyState<2||video.seeking:!image.complete))return;
    const edit=takeReview?.sequence||data;
    const ratio=edit.width/edit.height;
    const time=media===video?video.currentTime:0;
    if(!force&&layer.ratio===ratio&&layer.time===time&&layer.backdrop)return;
    if(!layer.backdrop){
      layer.backdrop=document.createElement('canvas');
      layer.backdrop.className='tl-blur';
      layer.backdrop.setAttribute('aria-hidden','true');
      box.prepend(layer.backdrop);
    }
    const target=layer.backdrop;
    const width=Math.max(1,Math.round(256*Math.min(1,ratio)));
    const height=Math.max(1,Math.round(256*Math.min(1,1/ratio)));
    if(target.width!==width||target.height!==height){
      target.width=width;target.height=height;
    }
    const sw=Math.min(w,h*ratio),sh=Math.min(h,w/ratio);
    const ctx=target.getContext('2d',{alpha:false});
    ctx.drawImage(media,(w-sw)/2,(h-sh)/2,sw,sh,0,0,width,height);
    layer.ratio=ratio;layer.time=time;
  }
  function clearBackdrop(layer){
    layer.backdrop?.remove();
    layer.backdrop=null;
    layer.box.style.removeProperty('--darken');
  }
  let primary=createLayer(), incoming;
  const cutawayView=window.YukiiCutaways?.create({frame:$('.tl-frame'),notify});
  const cutawayTrack=$('.tl-cutaway-track');
  let replaceDialog;
  action('addCutaway').hidden=!cutawayView||!options.pickCutaway;
  action('addCutaway').onclick=()=>{
    if(!captionsReady())return;
    stop();options.pickCutaway?.();
  };
  const layers=window.YukiiOverlays?.create({frame:$('.tl-frame'),notify});
  const overlayTrack=$('.tl-overlay-track');
  const videoRows=()=>window.YukiiOverlays?.rows(data)??[];
  const laneOf=c=>c.track??overlays().indexOf(c);
  const lockedLayer=c=>isOverlay(c)&&!!data.videoTracks?.[c.track]?.locked;
  function manageVideo(focus=isOverlay(selected)?laneOf(selected):videoRows().length-1){
    if(dragging||!captionsReady()||options.canEdit?.()===false)return;
    stop();
    cancelCapture();
    inspector.replaceChildren();
    layers.preview(overlays(),cursor,false,null,data.videoTracks);
    window.YukiiOverlays.manage(inspector,data,{
      focus,selected,
      close(){drawProps();seek(cursor);},
      save(i){
        commit();
        manageVideo(i);
        if(i>=0)revealVideoTrack(i);
      },
      insert(i){
        const lane=data.videoTracks?.[i]??overlays()[i];
        options.pickOverlay?.({i,lane});
      }
    });
  }
  action('videoTracks').hidden=!layers;
  action('videoTracks').onclick=()=>manageVideo();
  action('addOverlay').hidden=!layers||!options.pickOverlay;
  action('addOverlay').onclick=()=>{
    if(!captionsReady())return;
    stop();
    options.pickOverlay?.();
  };
  function clearLayer(layer){
    clearBackdrop(layer);
    layer.video.pause();
    if(layer.video.hasAttribute('src')){
      layer.video.removeAttribute('src');
      layer.video.load();
    }
    layer.image.removeAttribute('src');
    layer.box.hidden=true;
    layer.clip=layer.url=null;
  }
  function discardIncoming(){
    if(!incoming)return;
    clearLayer(incoming);
    incoming.box.remove();
    incoming=null;
  }

  // Browser playback uses the same source in-points as the server export.
  function syncMedia(el, position, volume, speed, cut=false){
    const seeking=cut||!rolling()||el.paused||el.playbackRate!==speed;
    if(el.playbackRate!==speed)el.playbackRate=speed;
    if(Math.abs(el.currentTime-position)>(seeking ? .0001 : .1*speed))el.currentTime=position;
    el.volume=clamp(volume,0,1);
    if(rolling()&&el.paused&&!el.ended){
      el.play().catch(e=>{if(playing&&e.name!=='AbortError')mediaError()});
    }
  }
  function prepareLayer(layer,clip){
    if(layer.url!==clip.url){
      clearLayer(layer);
      layer.url=clip.url;
      (clip.kind==='image'?layer.image:layer.video).src=clip.url;
    }
  }
  function showLayer(layer,clip,elapsed,volume,span,count){
    const {image,video,box}=layer;
    prepareLayer(layer,clip);
    box.hidden=false;
    image.hidden=clip.kind!=='image';
    video.hidden=clip.kind!=='video';
    const media=image.hidden?video:image;
    const gain=gainAt(clip,elapsed);
    const fit=fitOf(clip);
    media.style.objectFit=fit==='cover'?'cover':'contain';
    const frame=clip.camera&&frameIndex(count)-span.first;
    camera.apply(media,clip.camera?camera.at(clip.camera,camera.progress(frame,span.endFrame-span.first)):null);
    media.style.opacity=fit==='blur'?1:gain;
    if(!video.hidden){
      video.muted=!!clip.muted||!!(takeReview?.sequence||data).mainMuted;
      syncMedia(video,playbackTime(clip,elapsed),level(clip,gain)*volume,speedOf(clip),layer.clip!==clip);
    }
    layer.clip=clip;
    if(fit==='blur'){
      box.style.setProperty('--darken',1-gain);
      paintBackdrop(layer);
    }else if(layer.backdrop||box.style.getPropertyValue('--darken'))clearBackdrop(layer);
  }
  function preview(){
    // Rehearse a different cut without changing the document or the ruler.
    const edit=takeReview?.sequence||data;
    const {frames:count,duration}=takeReview?.timing||timing();
    const inside=cursor<=round(takeReview?.timing?count/edit.fps:duration);
    const frame=inside?transitions.sample(takeReview?.clips||edit.clips,data.fps,cursor):{};
    const {clip,elapsed,incoming:next,progress:p,audioProgress:mix=0}=frame;
    // Promote the already running decoder at the end of the overlap. An
    // opaque backing blends letterboxes and per-clip fades along with pixels.
    if(incoming&&incoming.clip===clip){
      [primary,incoming]=[incoming,primary];
      primary.box.classList.remove('tl-incoming');
      primary.box.style.opacity=primary.box.style.clipPath='';
    }
    if(clip)showLayer(primary,clip,elapsed,1-mix,frame.span,count);
    else if(primary.clip)clearLayer(primary);
    if(next){
      incoming??=createLayer();
      const type=next.transition.type;
      incoming.box.classList.add('tl-incoming');
      incoming.box.style.opacity=type==='dissolve'?p:1;
      const gap=(1-p)*100+'%';
      incoming.box.style.clipPath=type==='wipeleft'?'inset(0 0 0 '+gap+')':
        type==='wiperight'?'inset(0 '+gap+' 0 0)':'';
      showLayer(incoming,next,frame.incomingTime,mix,frame.incomingSpan,count);
    }else if(playing&&frame.upcoming){
      // Prime only the next shot and keep its audio paused until overlap.
      incoming??=createLayer();
      const upcoming=frame.upcoming;
      if(incoming.clip!==upcoming||incoming.url!==upcoming.url||!incoming.box.hidden){
        prepareLayer(incoming,upcoming);
        incoming.box.hidden=true;
        incoming.video.pause();
        if(upcoming.kind==='video')incoming.video.currentTime=upcoming.start;
        incoming.clip=upcoming;
      }
    }else discardIncoming();
    // Playback stops at total(), one tick beyond the final visible frame.
    // Outside the edit, still allow inspecting tails clipped by a ripple edit.
    const cutTime=inside&&count?frameIndex(count)/data.fps:cursor;
    const insert=cutawayView?.preview(edit.cutaways||[],cutTime,rolling(),data.fps);
    const visible=layers?.preview(edit.overlays||[],cursor,rolling(),
      !markDialog&&!takeReview&&isOverlay(selected)&&!lockedLayer(selected)?selected:null,edit.videoTracks);
    previewCaption(edit,cutTime);
    $('.tl-frame span').hidden=!!clip||!!insert||!!visible||!overlay.hidden;
    for(const c of edit.audio){
      let el=voices.get(c.id);
      if(el&&voiceURLs.get(el)!==c.url){
        discardVoice(c.id);
        el=null;
      }
      if(!rolling()||cursor<c.at||cursor>=c.at+c.duration){
        el?.pause();
        continue;
      }
      if(!el){
        el=new Audio(c.url);
        voiceURLs.set(el,c.url);
        el.onerror=mediaError;
        voices.set(c.id,el);
      }
      const t=cursor-c.at;
      syncMedia(el,playbackTime(c,t),level(c,gainAt(c,t)),speedOf(c));
    }
  }
  // Only committed timeline navigation is remembered. A temporary take
  // borrows the compositor but never changes the user's saved playhead.
  const positions=options.positions,positionPlan=window.YukiiPositionPlan;
  const timecode=$('.tl-timecode');
  let restoring=false,markDialog,dirtyPosition,positionTimer;
  function flushPosition(){
    clearTimeout(positionTimer);
    positionTimer=null;
    if(!dirtyPosition?.owner.id)return;
    const {owner,sequence,index,clip,open,scale}=dirtyPosition;
    dirtyPosition=null;
    const saved=positionPlan.capture(sequence,index,clip);
    positions.save(owner.id,saved?{...saved,open,zoom:scale}:null);
  }
  function rememberPosition(){
    if(!positions||!projectKey||restoring||takeReview)return;
    dirtyPosition={owner:projectKey,sequence:data,index:frameIndex(frameCount()),clip:selected,
      open:!host.hidden,scale:zoom};
    positionTimer??=setTimeout(flushPosition,playing?900:180);
  }
  if(positions){
    window.addEventListener('pagehide',flushPosition);
    document.addEventListener('visibilitychange',()=>{if(document.hidden)flushPosition();});
    window.addEventListener('storage',event=>{
      if(positions.affects(projectKey?.id,event.key))drawBookmarks();
    });
  }
  function drawBookmarks(){
    if(!positions||!projectKey?.id||host.hidden)return;
    const ruler=$('.tl-ruler');
    for(const marker of ruler.querySelectorAll('.tl-bookmark'))marker.remove();
    if(!frameCount())return;
    const marks=positions.entries(projectKey.id).map(item=>({
      name:item.name,...positionPlan.resolve(data,item.position)
    })).sort((a,b)=>a.frame-b.frame);
    const groups=[];
    for(const mark of marks){
      const x=mark.frame/data.fps*scale;
      if(groups.length&&x-groups.at(-1).x<16)groups.at(-1).marks.push(mark);
      else groups.push({x,marks:[mark]});
    }
    for(const {x,marks} of groups){
      const first=marks[0];
      const multiple=marks.length>1;
      const jump=append(ruler,'button','tl-bookmark',multiple?String(marks.length):'');
      jump.type='button';
      jump.dataset.frame=first.frame;
      jump.style.left=Math.max(0,x-7)+'px';
      jump.title=marks.map(m=>m.name+' · 第 '+(m.frame+1)+' 帧').join('\n');
      jump.setAttribute('aria-label',(multiple?'查看附近书签':'跳转到书签')+' '+jump.title);
      jump.onclick=()=>{
        if(!captionsReady()||dragging||options.canEdit?.()===false)return;
        if(multiple)return openPositions();
        land(first.frame,first.selected);
      };
    }
  }
  function land(index,clip){
    stop();
    selected=clip||null;
    captionEdit=null;
    panelPosition(index);
    rememberPosition();
    flushPosition();
    scroller.focus({preventScroll:true});
  }
  function panelPosition(index){
    draw(index/data.fps);
    if(host.hidden)return;
    scroller.scrollLeft=Math.max(0,cursor*scale-scroller.clientWidth/3);
    const marked=strip.querySelector('.tl-clip[aria-pressed=true]');
    if(marked){
      const top=marked.getBoundingClientRect().top-scroller.getBoundingClientRect().top;
      scroller.scrollTop+=top-Math.max($('.tl-ruler').offsetHeight+3,(scroller.clientHeight-marked.offsetHeight)/2);
    }
    inspector.scrollTop=0;
  }
  async function openPositions(){
    if(!positions||!positionPlan||!window.YukiiPositions||markDialog||dragging||takeReview||usageReview||
       options.canEdit?.()===false||!captionsReady())return;
    if(!frameCount())return notify('请先将画面加入时间线');
    if(captureTask)return notify('请等待当前取帧结束或先取消提取');
    stop();
    const owner=projectKey,original=checkpoint;
    try{
      if(!owner?.id)await options.beforeExport?.();
      if(markDialog||original!==checkpoint||!owner?.id||owner!==projectKey||host.hidden||
          document.querySelector('dialog[open]'))return;
      const id=owner.id,frame=frameIndex(frameCount()),frames=frameCount(),fps=data.fps;
      const valid=()=>owner===projectKey&&owner.id===id&&original===checkpoint;
      const resolve=position=>positionPlan.resolve(data,position).frame;
      const entries=()=>positions.entries(id).map(({id,name,position})=>({
        id,name,frame:resolve(position)
      })).sort((a,b)=>a.frame-b.frame);
      const check=()=>{
        if(!valid()||options.canEdit?.()===false)throw Error('项目或剪辑已变化，请重新打开剪辑位置');
      };
      // The picker borrows the actual composition. Scrubbing must not move
      // the editor cursor, write resume state or change the selected layer.
      const holder=document.createElement('div');
      let view;
      function show(index){
        if(!view||!valid())return;
        const previous=cursor;
        try{cursor=index/fps;preview();}
        finally{cursor=previous;}
      }
      function close(){
        if(!markDialog)return;
        markDialog=null;
        holder.replaceWith(screen);
        view.close();
        fitScreen();
        preview();
        drawBookmarks();
      }
      view=window.YukiiPositions.open({
        host,frame,frames,fps,entries:entries(),automatic:positions.automatic(id),preview:show,
        jump(index,key){
          check();
          let clip=null;
          if(key){
            const saved=positions.entries(id).find(item=>item.id===key);
            if(!saved)throw Error('书签已移除，请重新打开剪辑位置');
            ({frame:index,selected:clip}=positionPlan.resolve(data,saved.position));
          }
          close();
          land(index,clip);
        },
        async copy(index){
          check();
          await options.beforeExport();
          check();
          const path=positionPlan.link(id,index);
          if(!path)throw Error('无法定位这一帧');
          const link=location.origin+path;
          try{await navigator.clipboard.writeText(link);}
          catch{throw Object.assign(Error('无法自动复制，请手动复制本机链接'),{link});}
        },
        add(index,name){
          check();
          positions.add(id,name,positionPlan.capture(data,index,index===frame?selected:null),resolve);
          return entries();
        },
        rename(key,name){check();positions.rename(id,key,name,resolve);return entries();},
        remove(key){check();positions.remove(id,key);return entries();},
        toggle(enabled){
          check();
          const result=positions.toggle(id,enabled);
          if(result)rememberPosition();
          flushPosition();
          return result;
        },
        cancel:close
      });
      markDialog={close};
      screen.replaceWith(holder);
      view.mount.append(screen);
      fitScreen();
      show(frame);
    }catch(error){notify(error.message);}
  }
  timecode.onclick=openPositions;
  function seek(t){
    cursor=clamp(t,0,playing?total():maxEnd());
    refreshCapture?.();
    $('time').textContent=clock(cursor)+' / '+clock(total());
    const count=frameCount(), index=frameIndex(count);
    timecode.disabled=!count||!positions;
    rememberPosition();
    areaTools?.update(index,looping);
    counter.textContent=(index+1)+' / '+count+' 帧';
    // A disabled button loses keyboard focus. Keep subsequent steps in the editor.
    if((index<=0&&document.activeElement===prevFrame)||(index>=count-1&&document.activeElement===nextFrame)){
      scroller.focus({preventScroll:true});
    }
    prevFrame.disabled=index<=0;
    nextFrame.disabled=index>=count-1;
    $('.tl-head').style.left=cursor*scale+'px';
    if(!host.hidden)preview();
  }
  function stepFrames(delta){
    if(dragging)return;
    stop();
    const count=frameCount();
    if(!count)return;
    const index=frameIndex(count), target=clamp(index+delta,0,count-1);
    if(index!==target)seek(round(target/data.fps));
    const pos=cursor*scale;
    if(pos<scroller.scrollLeft||pos>scroller.scrollLeft+scroller.clientWidth-10){
      scroller.scrollLeft=Math.max(0,pos-scroller.clientWidth/2);
    }
  }
  prevFrame.title='上一帧 (←) · 按住 Shift 后退 10 帧';
  nextFrame.title='下一帧 (→) · 按住 Shift 前进 10 帧';
  prevFrame.onclick=e=>stepFrames(e.shiftKey?-10:-1);
  nextFrame.onclick=e=>stepFrames(e.shiftKey?10:1);
  function frame(){
    if(!playing)return;
    let time=(performance.now()-startTime)/1000;
    if(takeReview)return takeReview.frame(time);
    if(looping&&data.workArea){
      const {first,end}=data.workArea;
      const start=first/data.fps, span=(end-first)/data.fps;
      if(!rolling()){seek(start);return;}
      // Reset decoder clocks at every wrap, even for sub-100 ms loops.
      const cycles=Math.floor(Math.max(0,time-start)/span);
      if(cycles){
        pauseMedia();
        startTime+=cycles*span*1000;
        time-=cycles*span;
      }
      time=clamp(time,start,end/data.fps-1e-6);
    }
    seek(time);
    const pos=cursor*scale;
    if(pos>scroller.scrollLeft+scroller.clientWidth-10||pos<scroller.scrollLeft)scroller.scrollLeft=Math.max(0,pos-30);
    if(!looping&&cursor>=total())stop();
    else raf=requestAnimationFrame(frame);
  }
  function playPause(){
    if(playing)return stop();
    const duration=takeReview?.timing?.duration??total();
    if(!duration)return;
    if(cursor>=duration)cursor=0;
    startTime=performance.now()-cursor*1000;
    playing=true;
    play.innerHTML=icon('pause');
    play.title=play.ariaLabel='暂停';
    frame();
  }
  play.onclick=playPause;
  screen.onclick=e=>{
    if(e.target.closest('button,.tl-overlay-transform'))return;
    if(takeReview)takeReview.transport('play');
    else playPause();
  };
  action('first').onclick=()=>{stop();seek(0);scroller.scrollLeft=0};
  action('expand').onclick=async()=>{
    try{
      if(document.fullscreenElement===screen)await document.exitFullscreen();
      else await screen.requestFullscreen();
    }catch{notify('当前浏览器无法全屏播放')}
  };
  function fitScreen(){
    const edit=takeReview?.sequence||data;
    const ratio=edit.width/edit.height;
    const w=Math.min(screen.clientWidth,Math.max(0,screen.clientHeight-$('.tl-monitor').offsetHeight)*ratio);
    $('.tl-monitor span').textContent=edit.width+' × '+edit.height+'  ·  '+edit.fps+' fps';
    $('.tl-frame').style.width=w+'px';
    $('.tl-frame').style.height=w/ratio+'px';
  }
  function drawFades(clip,c,duration=c.duration){
    // During a trim, show the same proportional reduction that pointerup saves.
    const span=Math.max(duration,(c.fadeIn||0)+(c.fadeOut||0));
    for(const [length,side] of [[c.fadeIn,'start'],[c.fadeOut,'end']]){
      if(!length)continue;
      const name='tl-fade-'+side;
      const slope=clip.querySelector('.'+name)||append(clip,'i',name);
      slope.style.width=length/span*100+'%';
    }
  }
  function drawTracks(){
    if(host.hidden||dragging)return;
    previews?.clear();
    const focus=document.activeElement;
    const refocus=strip.contains(focus);
    const focusedClip=refocus&&focus.classList.contains('tl-clip')?focus.dataset.id:null;
    const focusedTrack=focus?.parentElement;
    let replacement;
    const full=Math.max(1,scroller.clientWidth-4);
    const last=maxEnd(),end=Math.max(last,frameCount()/data.fps);
    const base=Math.min(200,Math.max(1,full/Math.max(8,last+0.5)));
    fitButton.disabled=!end;
    if(!end)fitAll=false;
    if(fitAll)zoom=Math.max(1,full-12)/end/base;
    fitButton.setAttribute('aria-pressed',String(fitAll));
    scale=base*zoom;
    const width=fitAll?full:Math.max(full,Math.ceil(end*scale)+20);
    strip.style.width=width+'px';
    const ruler=$('.tl-ruler'), visual=$('.tl-visual'), audio=$('.tl-audio');
    for(const el of [ruler,visual,audio,overlayTrack,cutawayTrack])el.replaceChildren();
    const step=[.25,.5,1,2,5,10,15,30,60,120,300,600].find(s=>scale*s>50)||600;
    ruler.style.setProperty('--tick',step*scale/5+'px');
    for(let t=0;t*scale<width-24;t+=step){
      const label=append(ruler,'span','',t+'s');
      label.style.left=t*scale+'px';
    }
    function track(parent,asset,offset,lane){
      const clip=append(parent,'button','tl-clip');
      clip.type='button';
      clip.dataset.id=asset.id;
      if(focusedTrack===parent&&focusedClip===clip.dataset.id)replacement=clip;
      markSource(clip,asset);
      const speed=speedOf(asset);
      clip.title=(asset.name||asset.kind)+' · '+displayTime(asset.duration)+' 秒'+(speed===1?'':' · '+speedLabel(speed));
      if(asset.fadeIn)clip.title+=' · 淡入 '+displayTime(asset.fadeIn)+' 秒';
      if(asset.fadeOut)clip.title+=' · 淡出 '+displayTime(asset.fadeOut)+' 秒';
      if(asset.camera)clip.title+=asset.camera.length===1?' · 固定构图':' · '+asset.camera.length+' 个关键帧';
      clip.setAttribute('aria-label',clip.title);
      clip.setAttribute('aria-pressed',String(asset===selected));
      clip.style.left=offset*scale+'px';
      clip.style.width=Math.max(3,asset.duration*scale-2)+'px';
      if(asset.kind==='image'){
        const img=append(clip,'img','');
        img.alt='';img.draggable=false;img.src=asset.url;
      }else clip.innerHTML=icon(asset.kind);
      append(clip,'span','',clip.title);
      for(const key of asset.camera||[]){
        const mark=append(clip,'i','tl-key');
        mark.style.left='clamp(7px,'+key.t*100+'%,calc(100% - 7px))';
      }
      drawFades(clip,asset);
      for(const side of ['left','right']){
        const handle=append(clip,'i','tl-handle');
        handle.dataset.trim=side;
        handle.setAttribute('aria-hidden','true');
        handle.title=side==='left'?'拖动修剪开头':'拖动修剪结尾';
      }
      // Keep the centre usable for selecting and moving sub-second clips.
      clip.classList.toggle('tl-narrow',asset.duration*scale<18);
      if(parent===cutawayTrack){
        clip.title=(asset.disabled?'已停用':'替换')+' · '+clip.title;
        clip.classList.toggle('tl-bypassed',!!asset.disabled);
        clip.setAttribute('aria-label',clip.title);
        clip.querySelector('span').textContent=clip.title;
      }else if(parent===overlayTrack){
        clip.style.top=lane*36+'px';
        const row=data.videoTracks?.[asset.track];
        clip.classList.toggle('vt-muted',!!row?.hidden);
        clip.classList.toggle('vt-locked',!!row?.locked);
        clip.title=(row?.name||'V'+(laneOf(asset)+2))+(row?.locked?' · 已锁定':'')+
          (row?.hidden?' · 已隐藏':'')+' · '+clip.title;
        clip.setAttribute('aria-label',clip.title);
        clip.querySelector('span').textContent=clip.title;
      }else if(asset.kind==='audio')clip.style.top=lane*36+'px';
      clip.onclick=e=>{if(!e.detail)select(asset,offset)};
      if(asset.kind!=='image')previews?.attach(clip,asset);
    }
    const {spans}=timing();
    data.clips.forEach((c,i)=>{
      track(visual,c,round(spans[i].start),0);
      const clip=visual.lastElementChild;
      const lead=transitions.overlap(c), tail=transitions.overlap(data.clips[i+1]);
      if(lead||tail){
        // Each half of the overlap remains a hit target for its own trim handle.
        clip.classList.add('tl-overlap');
        clip.style.setProperty('--lead',Math.max(0,lead*scale-2)+'px');
        clip.style.setProperty('--tail',Math.max(0,tail*scale-2)+'px');
      }
    });
    data.clips.forEach((c,i)=>{
      if(!c.transition)return;
      const {type,duration}=c.transition;
      const band=append(visual,'button','tl-transition-band');
      band.type='button';
      band.title='第 '+(i+1)+' 个画面 · '+transitions.names[type]+' '+duration+' 秒 · 查看转场中点';
      band.setAttribute('aria-label',band.title);
      // Keep the midpoint control clear of both 11px trim grips and the
      // neighbouring clip bodies, even at fractional pixel scales.
      const width=Math.max(8,duration*scale-28);
      band.style.left=(spans[i].start+duration/2)*scale+'px';
      band.style.width=width+'px';
      band.dataset.type=type;
      if(width>36)band.innerHTML=icon(type==='dissolve'?'split':type==='wipeleft'?'left':'right');
      if(width>85)band.append(transitions.names[type]);
      band.onclick=()=>select(c,middle(i));
    });
    cutawayTrack.hidden=!cutaways().length;
    cutaways().forEach(c=>track(cutawayTrack,c,c.at,0));
    if(transitions.nearest(cutawayEnd()*data.fps)>frameCount()){
      const beyond=append(cutawayTrack,'div','tl-beyond');
      beyond.style.left=frameCount()/data.fps*scale+'px';
    }
    const tracks=videoRows();
    overlayTrack.hidden=!tracks.length;
    overlayTrack.style.height=tracks.length*36+'px';
    action('videoTracks').textContent='视频轨 · '+(tracks.length+1);
    action('videoTracks').classList.toggle('vt-main-muted',!!data.mainMuted);
    overlays().forEach(c=>track(overlayTrack,c,c.at,tracks.length-laneOf(c)-1));
    tracks.forEach((t,i)=>{
      if(overlays().some(c=>laneOf(c)===i))return;
      const hint=append(overlayTrack,'div','vt-empty','V'+(i+2)+' · '+(t.name||'空视频轨')+
        (t.locked?' · 已锁定':' · 点击「视频轨」添加素材'));
      hint.style.top=(tracks.length-1-i)*36+'px';
    });
    if(overlayEnd()>total()){
      const beyond=append(overlayTrack,'div','tl-beyond');
      beyond.style.left=total()*scale+'px';
    }
    markBlocks();
    data.audio.forEach((c,i)=>track(audio,c,c.at,i));
    drawCaptionTrack();
    audio.style.height=Math.max(data.audio.length,1)*36+'px';
    if(data.audio.some(c=>round(c.at+c.duration)>total())){
      const beyond=append(audio,'div','tl-beyond');
      beyond.style.left=total()*scale+'px';
    }
    if(!data.clips.length)append(visual,'small','','将图片或视频加入时间线');
    if(!data.audio.length)append(audio,'small','',keys.clientWidth?'拖入音频素材':'音频轨');
    $('.tl-head').style.left=cursor*scale+'px';
    const frames=frameCount();
    areaTools?.draw({area:data.workArea?{...data.workArea}:null,frames,fps:data.fps,index:frameIndex(frames),scale});
    trackKeys([[lane,'字幕'],[overlayTrack,'叠加'],[cutawayTrack,'替换'],[visual,'画面'],[audio,'音频']]);
    drawBookmarks();
    areaTools?.update(frameIndex(frames),looping);
    busyTools();
    fitScreen();
    // A resize may redraw between focusing a clip and pressing Enter.
    if(refocus)(replacement||scroller).focus({preventScroll:true});
  }
  function setZoom(multiplier){
    if(dragging)return;
    const anchor=clamp(cursor*scale-scroller.scrollLeft,0,scroller.clientWidth*.9);
    fitAll=!multiplier;
    if(!fitAll)zoom=multiplier>1?Math.max(zoom,Math.min(20,zoom*multiplier)):
      Math.min(zoom,Math.max(.5,zoom*multiplier));
    drawTracks();
    scroller.scrollLeft=fitAll?0:Math.max(0,cursor*scale-anchor);
    rememberPosition();
  }
  action('zoomFit').onclick=()=>setZoom(0);
  action('zoomIn').onclick=()=>setZoom(1.5);
  action('zoomOut').onclick=()=>setZoom(1/1.5);
  function select(c,t,extend=false){
    if(!captionsReady())return false;
    rangeAnchor=extend&&data.clips.includes(c)&&data.clips.includes(selected)?rangeAnchor||selected:null;
    stop();selected=c;captionEdit=null;drawProps();seek(t);
    markBlocks();
    lane.querySelector('[aria-pressed=true]')?.setAttribute('aria-pressed','false');
    strip.querySelectorAll('.tl-clip').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.id===String(c.id))));
    return true;
  }
  function commit(t=cursor,added){
    rangeAnchor=null;
    data.clips.forEach((item,i)=>{
      if(item.editGroup&&blockAt(i).first===blockAt(i).last)delete item.editGroup;
    });
    retimeDialog?.close();
    markDialog?.close();markDialog=null;
    takeReview?.close();
    usageReview?.close();
    const problem=transitions.validate(data.clips,data.fps)||window.YukiiReplace?.validate(cutaways())||
      window.YukiiOverlays?.check(data,checkpoint);
    if(problem){
      const id=selected?.id;
      data=clone(checkpoint);
      selected=[...data.clips,...data.audio,...overlays(),...cutaways()].find(c=>c.id===id);
      stop();draw();
      return notify(problem);
    }
    cancelBatch('时间线已修改，本批镜头未加入');
    fitWorkArea();
    stop();draw(t);
    checkpoint=clone(data);
    change(clone(data),added);
  }
  const available=c=>round(absolute(c)?limit-c.at:
    Math.min(limit,limit-total()+c.duration));
  const maxDuration=c=>Math.max(.05,Math.min(available(c),
    c.sourceDuration?(c.sourceDuration-c.start)/speedOf(c):limit));
  // Derive every preview from the original clip. Only pointerup edits the document.
  function trimmed(c,side,delta){
    if(isCutaway(c))return window.YukiiReplace.trim(c,side,delta,data.fps);
    const minimum=minDuration(c);
    if(side==='right')return {duration:clamp(round(c.duration+delta),minimum,maxDuration(c))};
    // Only the main picture track ripples. Other tracks keep their out-point.
    const speed=speedOf(c);
    const earliest=absolute(c)?-c.at:total()-limit;
    const min=c.kind==='image'?earliest:Math.max(earliest,-c.start/speed);
    const max=c.kind==='image'?c.duration-minimum:Math.min(c.duration-minimum,(86400-c.start)/speed);
    const amount=clamp(round(delta),min,max);
    const result={duration:Math.max(minimum,c.duration-amount)};
    if(c.kind!=='image')result.start=sourceTime(c,amount);
    if(absolute(c))result.at=round(c.at+amount);
    return result;
  }
  function snapFrames(d){
    if(d.frames)return d.frames;
    const cuts=d.cuts??=timing(), frames=new Set([0]);
    const add=time=>frames.add(transitions.nearest(time*data.fps));
    for(const [i,span] of cuts.spans.entries()){
      if(data.clips[i]!==d.c){frames.add(span.first);frames.add(span.endFrame);}
    }
    for(const item of [...data.audio,...overlays(),...cutaways()]){
      if(item!==d.c){add(item.at);add(item.at+item.duration);}
    }
    for(const cue of cues()){add(cue.start);add(cue.end);}
    if(data.workArea){frames.add(data.workArea.first);frames.add(data.workArea.end);}
    add(d.playhead);
    return d.frames=[...frames];
  }
  function trimEdit(d,x,alt){
    const {c,side,offset,t}=d,delta=timeAtX(x)-t;
    const edit=trimmed(c,side,delta);
    // A left trim on the primary track ripples the out-point, not the
    // visible left edge. Only offer a guide when it survives the edit.
    if(alt||(!absolute(c)&&side==='left'))return {edit};
    const left=side==='left',base=left?offset:offset+c.duration;
    let best=Math.min(6/scale,3/data.fps)+1e-9,result={edit};
    for(const frame of snapFrames(d)){
      const target=frame/data.fps,dist=Math.abs(base+delta-target);
      if(dist>=best)continue;
      const snapped=trimmed(c,side,target-base);
      if(Math.abs((left?snapped.at:offset+snapped.duration)-target)>.000001)continue;
      best=dist;result={edit:snapped,frame};
    }
    return result;
  }
  function trimPreview(e){
    const {btn,c,side,t,offset}=dragging;
    dragging.moveX=e.clientX;
    const {edit,frame}=trimEdit(dragging,e.clientX,e.altKey);
    const left=offset+(side==='left'?c.duration-edit.duration:0);
    btn.style.left=left*scale+'px';
    btn.style.width=Math.max(3,edit.duration*scale-2)+'px';
    btn.style.zIndex='3';
    drawFades(btn,c,edit.duration);
    const tip=dragging.tip??=append(host,'output','tl-trim-tip');
    const details=['时长 '+edit.duration.toFixed(3)+' 秒'];
    if(frame!==undefined){
      const line=dragging.guide??=append(strip,'div','tl-snap-guide');
      line.style.left=frame/data.fps*scale+'px';
      details.push('对齐第 '+(frame+1)+' 帧');
    }else{dragging.guide?.remove();dragging.guide=null;}
    if(c.kind!=='image')details.push('入点 '+(edit.start??c.start).toFixed(3));
    if(absolute(c))details.push('位置 '+(edit.at??c.at).toFixed(3));
    tip.textContent=details.join(' · ');
    placeTip(tip,btn,e.clientX);
  }
  function placeTip(tip,btn,x){
    tip.style.left=clamp(x-tip.offsetWidth/2,4,innerWidth-tip.offsetWidth-4)+'px';
    tip.style.top=Math.max(0,btn.getBoundingClientRect().top-tip.offsetHeight-6)+'px';
  }
  // Only move independent tracks. Measure against rendered frame boundaries,
  // including both ends of dissolves. Never quantize a free audio/overlay drag.
  function movePosition(d,x,alt){
    const {c,t}=d, fps=data.fps, max=limit-c.duration;
    const raw=c.at+timeAtX(x)-t, replacement=isCutaway(c);
    const position=v=>replacement?clamp(transitions.nearest(v*fps)/fps,0,max):round(clamp(v,0,max));
    let result={at:position(raw)};
    if(alt||raw<0||raw>max)return result;
    let best=Math.min(6/scale,3/fps)+1e-9;
    for(const tail of [false,true]){
      const offset=tail?c.duration:0;
        for(const frame of snapFrames(d)){
          const target=frame/fps-offset;
          const distance=Math.abs(target-raw);
          if(distance>=best||target< -1e-9||target>max+1e-9)continue;
          const at=position(target);
          // A previous fps may have left a replacement with a fractional duration.
          if(Math.abs(at-target)>1e-6)continue;
          if(replacement&&cutaways().some(other=>other!==c&&
            at<other.at+other.duration-1e-6&&at+c.duration>other.at+1e-6))continue;
          best=distance;
          result={at,frame,tail};
        }
    }
    return result;
  }
  function verticalMove(d,y,at){
    if(!isOverlay(d.c))return null;
    const from=laneOf(d.c),rows=videoRows();
    const to=clamp(from-Math.round((y-d.y)/36),0,rows.length-1);
    const issue=rows[to].locked?'轨道已锁定':overlays().some(c=>c!==d.c&&laneOf(c)===to&&
      at<c.at+c.duration-1e-6&&at+d.c.duration>c.at+1e-6)?'与其他片段重叠':'';
    return {from,to,issue};
  }
  function movePreview(d,x,alt,y=d.moveY){
    d.moveX=x;
    d.moveY=y;
    const {at,frame,tail}=movePosition(d,x,alt);
    const vertical=verticalMove(d,y,at);
    const dy=vertical?(vertical.from-vertical.to)*36:0;
    d.btn.style.transform='translateX('+((at-d.c.at)*scale)+'px)'+(dy?' translateY('+dy+'px)':'');
    const tip=d.tip??=append(host,'output','tl-trim-tip');
    if(frame!==undefined){
      const line=d.guide??=append(strip,'div','tl-snap-guide');
      line.style.left=frame/data.fps*scale+'px';
      const target=frame===d.cuts.frames?'片尾':'第 '+(frame+1)+' 帧';
      tip.textContent=(tail?'终点':'起点')+'对齐'+target+' · 按住 Alt 取消吸附';
    }else{
      d.guide?.remove();
      d.guide=null;
      tip.textContent='位置 '+at.toFixed(3)+' 秒'+(alt?' · 自由拖动':'');
    }
    if(vertical){
      const {to,issue}=vertical;
      d.btn.classList.toggle('vt-invalid',!!issue);
      tip.textContent='V'+(to+2)+' · '+(issue||tip.textContent);
    }
    placeTip(tip,d.btn,x);
  }
  function altMove(e){
    if(e.key==='Alt'&&dragging?.moveX!=null){
      e.preventDefault();
      if(dragging.side)trimPreview({clientX:dragging.moveX,altKey:e.type==='keydown'});
      else movePreview(dragging,dragging.moveX,e.type==='keydown');
    }
  }
  function endDrag(){
    const d=dragging;
    if(!d)return;
    dragging=null;
    d.tip?.remove();
    d.guide?.remove();
    window.removeEventListener('keydown',altMove,true);
    window.removeEventListener('keyup',altMove,true);
    strip.classList.remove('tl-trimming');
    window.removeEventListener('keydown',cancelKey,true);
    window.removeEventListener('blur',cancelDrag);
    if(strip.hasPointerCapture(d.pointer))strip.releasePointerCapture(d.pointer);
    return d;
  }
  function cancelDrag(){
    if(endDrag())drawTracks();
  }
  function cancelKey(e){
    if(e.key!=='Escape')return;
    e.preventDefault();e.stopPropagation();cancelDrag();
  }
  const timeAtX=x=>(x-strip.getBoundingClientRect().left)/scale;
  const point=e=>timeAtX(e.clientX);
  strip.onpointerdown=e=>{
    if(e.button!==0||dragging||e.target.closest('.tl-caption,.tl-transition-band,.tl-workarea,.tl-bookmark'))return;
    const btn=e.target.closest('.tl-clip');
    stop();
    const t=point(e);
    const list=btn?.parentElement===overlayTrack?overlays():btn?.parentElement===cutawayTrack?cutaways():[...data.clips,...data.audio];
    const c=btn&&list.find(c=>String(c.id)===btn.dataset.id);
    if(c&&lockedLayer(c))return notify('此轨道已锁定，请先解锁');
    const side=e.target.closest('.tl-handle')?.dataset.trim;
    const offset=c?(absolute(c)?c.at:at(data.clips.indexOf(c))):0;
    const playhead=cursor;
    if(c){if(!select(c,t,e.shiftKey&&!side))return;}
    else{scroller.focus({preventScroll:true});seek(t);}
    dragging={c,btn,t,x:e.clientX,y:e.clientY,side,offset,pointer:e.pointerId,playhead};
    if(c&&!side&&!absolute(c)){
      const {first,last}=editRange(data.clips.indexOf(c));
      dragging.members=Array.from($('.tl-visual').querySelectorAll('.tl-clip')).slice(first,last+1);
    }
    if(c&&(side||absolute(c))){
      window.addEventListener('keydown',altMove,true);
      window.addEventListener('keyup',altMove,true);
    }
    strip.setPointerCapture(e.pointerId);
    if(side)strip.classList.add('tl-trimming');
    window.addEventListener('keydown',cancelKey,true);
    window.addEventListener('blur',cancelDrag);
  };
  strip.onpointermove=e=>{
    if(dragging?.pointer!==e.pointerId)return;
    const {c,btn,t,x,side}=dragging;
    if(!c){seek(point(e));return}
    if(Math.abs(e.clientX-x)<(side?2:4)&&!dragging.moved&&
        (side||!isOverlay(c)||Math.abs(e.clientY-dragging.y)<18))return;
    dragging.moved=true;
    if(side)return trimPreview(e);
    btn.style.zIndex='3';
    if(absolute(c))return movePreview(dragging,e.clientX,e.altKey,e.clientY);
    for(const item of dragging.members){
      item.style.zIndex='3';item.style.transform='translateX('+Math.round((point(e)-t)*scale)+'px)';
    }
  };
  strip.onpointerup=e=>{
    if(dragging?.pointer!==e.pointerId)return;
    const d=endDrag();
    const {c,moved,t,side,offset}=d;
    if(!moved)return;
    if(side){
      const {edit}=trimEdit(d,e.clientX,e.altKey);
      if(edit.duration===c.duration)return drawTracks();
      Object.assign(c,edit);
      if(isCutaway(c)){
        for(const key of ['fadeIn','fadeOut'])if(c[key]>c.duration)c[key]=c.duration;
      }else fitFades(c);
      const start=absolute(c)?c.at:offset;
      commit(side==='left'?start:start+c.duration-(isCutaway(c)?1/data.fps:.001));
    }else if(absolute(c)){
      const move=movePosition(d,e.clientX,e.altKey);
      const vertical=verticalMove(d,e.clientY,move.at);
      if(vertical?.issue){drawTracks();return notify(vertical.issue+'，已保留原位置');}
      if(vertical&&vertical.from!==vertical.to){
        window.YukiiOverlays.materialize(data);
        c.track=vertical.to;
        window.YukiiOverlays.order(data);
      }else if(move.at===c.at)return drawTracks();
      c.at=move.at;
      commit(c.at);
    }else{
      const target=data.clips.findIndex((_,i)=>point(e)<at(i+1));
      moveTo(target===-1?data.clips.length-1:target);
    }
  };
  strip.onpointercancel=strip.onlostpointercapture=e=>{
    if(dragging?.pointer===e.pointerId)cancelDrag();
  };
  function moveTo(index){
    const items=data.clips,from=items.indexOf(selected);
    const {first,last}=editRange(from);
    if(index<0||index>=items.length||(index>=first&&index<=last))return drawTracks();
    const target=blockAt(index);
    // Reordering replaces shots, leaving effects at their edit points.
    const slots=items.map(c=>c.transition);
    const moving=items.splice(first,last-first+1);
    items.splice(index<first?target.first:target.last+1-moving.length,0,...moving);
    items.forEach((c,i)=>{
      if(slots[i])c.transition=slots[i];
      else delete c.transition;
    });
    commit(at(items.indexOf(selected)));
  }

  // A clip owns its media URL. Canvas changes only affect the comparison badge.
  const resolveSource=c=>c.originNodeId ? options.resolve?.(c.originNodeId) : null;
  const sameAsset=(c,src)=>src?.url===c.url && src.kind===c.kind &&
    (src.id==null || c.assetId==null || src.id===c.assetId);
  function markSource(button,c){
    const source=resolveSource(c);
    button.classList.toggle('tl-new',Boolean(source?.url&&!sameAsset(c,source)));
  }
  function refreshSources(){
    if(!options.resolve)return;
    const review=$('.tl-board-pick');
    if(review&&selected)review.hidden=options.hasAlternative?.(selected)===false;
    refreshConform();
    const byId=new Map([...data.clips,...data.audio,...overlays(),...cutaways()].map(c=>[String(c.id),c]));
    strip.querySelectorAll('.tl-clip').forEach(button=>{
      const c=byId.get(button.dataset.id);
      if(c)markSource(button,c);
    });
    const row=$('.tl-source');
    if(!row||!selected||isCutaway(selected))return;
    const clip=selected, src=resolveSource(clip);
    const items=takesFor(clip);
    const key=JSON.stringify([src?.id,src?.url,src?.kind,items.map(v=>v.id)]);
    if(row.dataset.key===key)return;
    row.dataset.key=key;
    row.replaceChildren();
    if(data.clips.includes(clip))reviewButton(row,clip);
    if(!src?.url){
      append(row,'span','','来源不可用 · 已保留片段');
      return;
    }
    if(options.locate){
      append(row,'button','tl-locate','定位来源').onclick=()=>options.locate(clip.originNodeId);
    }
    if(items.length){
      const takes=append(row,'button','tl-takes','选片 · '+items.length);
      takes.title='在剪辑中试看片段的历史版本';
      takes.onclick=()=>reviewTakes(clip);
    }
    if(sameAsset(clip,src)){
      append(row,'span','','已锁定');
      return;
    }
    const swap=append(row,'button','tl-swap','换用新版');
    swap.title='替换此片段的素材，保留原剪辑区间';
    swap.onclick=async()=>{
      const ticket=generation, candidate={...src};
      if(candidate.kind!==clip.kind)return notify('新版素材类型不同，已保留原片段');
      swap.disabled=true;
      swap.textContent='检查中…';
      try{
        let duration;
        if(clip.kind==='image'){
          const probe=new Image();
          probe.src=candidate.url;
          await probe.decode();
        }else{
          duration=await durationOf(candidate);
        }
        if(ticket!==generation||selected!==clip||!swap.isConnected)return;
        const latest=resolveSource(clip);
        if(!latest||latest.url!==candidate.url||latest.kind!==candidate.kind||latest.id!==candidate.id){
          refreshSources();
          return notify('来源已变化，请重新选择版本');
        }
        const end=sourceEnd(clip);
        if(duration!=null&&round(duration)<.05)return notify('新版素材不足 0.05 秒，已保留原片段');
        if(duration!=null&&round(duration)<end){
          return notify('新版只有 '+displayTime(duration)+' 秒，原片段需要到 '+displayTime(end)+' 秒，已保留原片段');
        }
        stop();
        voices.delete(clip.id);
        clip.assetId=candidate.id;
        clip.name=candidate.name||candidate.kind;
        clip.url=candidate.url;
        if(duration!=null)clip.sourceDuration=round(duration);
        commit();
      }catch(err){
        if(ticket===generation)notify('无法读取新版素材，已保留原片段');
      }finally{
        swap.disabled=false;
        swap.textContent='换用新版';
      }
    };
  }
  function takesFor(clip){
    if(!window.YukiiTakePlan||!window.YukiiTakeReview||!options.takes||
        !data.clips.includes(clip)||!clip.originNodeId)return [];
    const items=options.takes(clip.originNodeId).filter(v=>v?.kind===clip.kind&&v.id&&v.url);
    // A rewired result can have a completely different generation history.
    return items.length>1&&items.some(v=>sameAsset(clip,v))?items:[];
  }
  function revealUse(row,edited,retained,keepTime=false){
    options.revealUsage?.();
    if(host.hidden)toggle(true);
    // Visual clips share the renderer's frame grid. Sound can start within a frame.
    const time=keepTime?cursor:row.track==='audio'||row.end<=row.first?row.at:row.first/data.fps;
    if(edited){
      for(const [index,sound] of data.audio.entries()){
        if(edited.audio[index]===sound)continue;
        discardVoice(sound.id);
      }
      data=edited;
      selected=data[row.track][row.index];
      captionEdit=null;
      commit(time,retained);
    }else select(data[row.track][row.index],time);
    // Track and index also disambiguate older projects without clip IDs.
    const track={clips:$('.tl-visual'),audio:$('.tl-audio'),overlays:overlayTrack,cutaways:cutawayTrack}[row.track];
    const target=track.querySelectorAll('.tl-clip')[row.index];
    scroller.scrollLeft=Math.max(0,time*scale-scroller.clientWidth/3);
    if(target){
      const top=target.getBoundingClientRect().top-scroller.getBoundingClientRect().top;
      scroller.scrollTop+=top-Math.max($('.tl-ruler').offsetHeight+3,(scroller.clientHeight-target.offsetHeight)/2);
      target.focus({preventScroll:true});
    }
    inspector.scrollTop=0;
  }
  // Resolve against the live cut. Repeated clicks visit every use in playback order.
  function locateUses(origin,assets){
    if(!assets?.length||dragging||takeReview||usageReview||!captionsReady()||options.canEdit?.()===false)return;
    const rows=assets.flatMap(a=>window.YukiiUsagePlan.list(data,{url:a.url,kind:a.kind||'image'}).filter(r=>{
      const clip=data[r.track][r.index];
      return clip.originNodeId===origin&&(clip.assetId==null||clip.assetId===a.id);
    })).sort((a,b)=>a.at-b.at);
    if(!rows.length)return notify('这份素材已不在时间线上');
    const current=host.hidden?-1:rows.findIndex(r=>data[r.track][r.index]===selected);
    const index=(current+1)%rows.length,row=rows[index];
    revealUse(row);
    const prefix=rows.length>1?'用量 '+(index+1)+' / '+rows.length+' · ':'';
    notify(prefix+(row.outside?'片段位于成片范围之外':row.disabled?'片段已隐藏或停用':row.name));
  }
  let boardProbe;
  function boardTarget(){
    const clip=selected,original=checkpoint,owner=projectKey;
    const ready=()=>!host.hidden&&clip&&selected===clip&&checkpoint===original&&owner===projectKey&&
      !dragging&&!takeReview&&!usageReview&&!captionEdit&&!cameraEditor&&!pendingAdds&&!pendingBatch&&
      !captureTask&&!lockedLayer(clip)&&options.canEdit?.()!==false;
    const plan=window.YukiiUsagePlan;
    if(!plan||!ready()||clip.kind==='audio')return null;
    const items=plan.list(data,clip),row=items.find(r=>data[r.track][r.index]===clip);
    if(!row)return null;
    const track={clips:'主画面',overlays:'画中画',cutaways:'替换镜头'}[row.track];
    const label=track+' '+(row.index+1)+' · '+row.name;
    // A second use of the same URL can have unrelated timing and framing.
    const accepts=a=>a.kind===clip.kind&&a.url!==clip.url;
    async function apply(candidate,valid){
      if(!ready()||!accepts(candidate)||!valid())return notify('来源或剪辑已变化，请重新评审');
      boardProbe?.abort();
      const probe=boardProbe=new AbortController();
      stop();
      try{
        const seconds=await probeMedia(candidate,probe.signal);
        if(probe.signal.aborted)return;
        if(!ready()||!valid())return notify('来源或剪辑已变化，已保留原片段');
        const next=plan.replace(data,clip,[row.key],candidate,seconds);
        const problem=window.YukiiOverlays?.check(next,checkpoint);
        if(problem)throw Error(problem);
        const former={id:clip.assetId,url:clip.url,name:clip.name,kind:clip.kind};
        const retained=items.length===1?options.retainUsage?.(former):null;
        const frame=frameIndex(frameCount());
        revealUse(row,next,retained,frame>=row.first&&frame<row.end);
        notify('已更新'+track+'第 '+(row.index+1)+' 段 · 其他片段未改动，可撤销');
      }catch(error){
        if(!probe.signal.aborted)notify(error.message);
      }finally{if(boardProbe===probe)boardProbe=null;}
    }
    const frame=frameIndex(frameCount());
    const elapsed=frame>=row.first&&frame<row.end?Math.max(0,frame/data.fps-row.at):0;
    const time=clip.kind==='video'?playbackTime(clip,elapsed):0;
    return {label,origin:clip.originNodeId,url:clip.url,kind:clip.kind,time,apply,accepts};
  }
  function reviewButton(parent,clip){
    if(!options.reviewBoard||clip.kind==='audio'||!parent)return;
    const b=append(parent,'button','tl-board-pick','评审换版');
    b.hidden=options.hasAlternative?.(clip)===false;
    b.type='button';
    b.setAttribute('aria-haspopup','dialog');
    b.title='前往结果墙，比较不同版本并仅替换这个片段';
    b.onclick=()=>{
      if(clip!==selected)return;
      const target=boardTarget();
      if(!target)return notify('请先完成当前时间线操作');
      options.reviewBoard(target);
    };
  }
  function usageButton(parent,clip){
    if(!data.clips.includes(clip)||!clip.originNodeId||!options.resolve)reviewButton(parent,clip);
    if(!options.usageAssets||!window.YukiiUsagePlan||!window.YukiiUsageReview)return;
    const button=append(parent,'button','tl-usage','用量');
    button.type='button';
    button.title='查看时间线用量、定位或更换素材';
    button.setAttribute('aria-haspopup','dialog');
    button.onclick=()=>reviewUsage(clip,clip);
  }
  function reviewUsage(asset,clip){
    const plan=window.YukiiUsagePlan;
    if(!plan||!window.YukiiUsageReview)return notify('请刷新页面后重试');
    if(usageReview||takeReview||dragging||!captionsReady()||options.canEdit?.()===false)return;
    if(captureTask)return notify('请等待当前取帧结束或先取消提取');
    let items;
    try{items=plan.list(data,asset);}
    catch(error){return notify(error.message);}
    if(!items.length)return notify('当前时间线已没有这份素材');
    const catalog=options.usageAssets(asset.kind);
    const source=catalog.find(a=>a.url===asset.url);
    if(!source)return notify('素材库已变化，请重新选择');
    const candidates=catalog.filter(a=>a.url!==source.url);
    const initial=items.find(row=>data[row.track][row.index]===clip)?.key;
    const original=checkpoint,owner=projectKey;
    const session={close};
    let probe,view;
    const live=()=>usageReview===session&&checkpoint===original&&owner===options.projectKey?.()&&
      !dragging&&options.canEdit?.()!==false;
    function close(){
      if(usageReview!==session)return;
      usageReview=null;
      probe?.abort();
      view.close();
    }
    function locate(key){
      const row=items.find(r=>r.key===key);
      if(!live()||!row){close();return notify('时间线已变化，请重新选择');}
      close();
      revealUse(row);
      if(row.outside)notify('此片段位于成片范围之外');
      else if(row.disabled)notify('此替换镜头已停用，预览显示原画面');
    }
    async function apply(keys,candidate){
      if(!live()||!candidates.includes(candidate))throw Error('素材或时间线已变化，请重新选择');
      probe?.abort();
      const task=probe=new AbortController();
      const seconds=await probeMedia(candidate,task.signal);
      if(task.signal.aborted)return;
      if(!live())throw Error('时间线已变化，请重新选择');
      // Generation may have completed while the media decoder was pending.
      const current=options.usageAssets(source.kind).find(a=>a.url===candidate.url);
      if(!current||current.id!==candidate.id||current.originNodeId!==candidate.originNodeId)
        throw Error('候选素材来源已变化，请重新打开用量');
      const next=plan.replace(data,source,keys,current,seconds);
      const changed=items.filter(r=>keys.includes(r.key));
      const retained=changed.length===items.length?options.retainUsage?.(source):null;
      close();
      revealUse(changed.find(r=>r.key===initial)||changed[0],next,retained);
      notify('已替换 '+changed.length+' 处时间线素材，可一次撤销');
    }
    stop();
    view=window.YukiiUsageReview.open({asset:source,items,candidates,fps:data.fps,initial,locate,apply,cancel:close});
    usageReview=session;
  }
  function discardVoice(id){
    const player=voices.get(id);
    if(!player)return;
    player.pause();
    player.onerror=null;
    player.removeAttribute('src');
    player.load();
    voices.delete(id);
  }

  // Counting must stay cheap: drawing the canvas and dragging cards invoke
  // refreshSources frequently. Build the precise frame plan only on opening.
  function conformCount(scope){
    if(!data||!options.resolve||!window.YukiiConformPlan||!window.YukiiConform)return 0;
    const sources=new Map();
    let count=0;
    for(const c of [...data.clips,...overlays(),...cutaways(),...data.audio]){
      const id=c.originNodeId;
      if(!id||(scope&&!scope.has(id)))continue;
      if(!sources.has(id))sources.set(id,options.resolve(id));
      if(!sameAsset(c,sources.get(id)))count++;
    }
    return count;
  }
  function refreshConform(){
    const count=conformCount(),entry=action('conform');
    entry.hidden=!count;
    entry.textContent='同步画布版本 · '+count;
  }
  action('conform').onclick=()=>reviewConform();
  action('compareExports').onclick=options.compareExports;
  function refreshExports(count){
    action('compareExports').hidden=count<2;
  }

  function hasBranchClips(targets){
    return !!(data&&targets.size&&[...data.clips,...overlays(),...cutaways(),...data.audio]
      .some(c=>targets.has(c.originNodeId)));
  }
  function reviewConform(scope,branch){
    if(takeReview||usageReview||dragging||!captionsReady()||options.canEdit?.()===false)return;
    if(captureTask||pendingBatch||pendingAdds)return notify('请等待取帧或入轨完成');
    const plan=window.YukiiConformPlan;
    let rows;
    try{
      rows=plan.list(data,options.conformSource||options.resolve,options.takes,branch?.targets);
      if(scope)rows=rows.filter(row=>scope.has(row.originNodeId));
    }catch(err){return notify(err.message);}
    if(!rows.length)return notify('没有需要核对的画布版本');
    if(host.hidden)toggle(true);
    const sequence=data,savedTime=cursor,original=checkpoint,owner=projectKey;
    const holder=document.createElement('div'),rate=sequence.fps;
    const session={sequence,frame:tick,transport,error,close};
    let view,first=0,end=0,current,probe,revision=0;
    const live=()=>takeReview===session&&data===sequence&&checkpoint===original&&
      owner===options.projectKey?.()&&!dragging&&options.canEdit?.()!==false;
    const position=()=>clamp(frameIndex(frameCount()),first,end-1);
    function show(time){
      cursor=time;
      preview();
      view.frame(time,playing);
    }
    function tick(time){
      if(time>=end/rate){
        pauseMedia();
        const span=(end-first)/rate;
        const offset=span*Math.floor((time-first/rate)/span);
        startTime+=offset*1000;
        time-=offset;
      }
      show(clamp(time,first/rate,end/rate-1e-6));
      if(playing)raf=requestAnimationFrame(frame);
    }
    function transport(command,value){
      if(!live()||probe||end<=first)return;
      if(command==='play'&&!playing){
        if(position()===end-1)cursor=first/rate;
        playPause();
        return;
      }
      stop();
      if(command==='seek'&&Number.isSafeInteger(value)){
        show(clamp(value,first,end-1)/rate);
        return;
      }
      const step=command==='prev'?-1:command==='next'?1:0;
      show(clamp(position()+step,first,end-1)/rate);
    }
    function error(){
      if(takeReview!==session)return;
      view.frame(cursor,false);
      view.error('无法预览此处的媒体，请检查文件和浏览器的解码支持');
    }
    // Re-probe even a previously previewed take on Apply. Group by the
    // actual file, not by source or by the number of cuts that use it.
    async function prepare(keys){
      if(!live())throw Error('时间线已变化，请重新打开同步窗口');
      probe?.abort();
      const task=probe=new AbortController();
      const selected=new Set(keys),seconds=new Map();
      try{
        const files=new Map();
        for(const row of rows)if(selected.has(row.key)){
          if(row.issue)throw Error(row.issue);
          files.set(row.to.url,row.to);
        }
        const pending=files.values();
        async function check(){
          for(const item of pending){
            if(!live()||task.signal.aborted)throw Error('检查已取消');
            try{seconds.set(item.url,await probeMedia(item,task.signal));}
            catch(err){throw Error(item.name+' · '+err.message);}
          }
        }
        await Promise.all(Array.from({length:Math.min(files.size,3)},check));
        if(!live()||task.signal.aborted)throw Error('检查已取消');
        return plan.apply(sequence,rows,keys,seconds);
      }finally{
        task.abort();
        if(task===probe)probe=null;
      }
    }
    async function choose(row,originalOnly,batch){
      if(!live()||!rows.includes(row))throw Error('请重新核对镜头来源');
      const ticket=++revision;
      stop();
      probe?.abort();
      probe=null;
      first=batch?0:Math.max(0,row.first);
      end=batch?frameCount():Math.min(row.end,frameCount());
      const index=current===row?position():first;
      current=row;
      session.sequence=sequence;
      const time=end>first?index/rate:row.at;
      if(originalOnly||(!batch&&row.issue))return show(time);
      cursor=time;
      const edit=await prepare(batch||[row.key]);
      if(!live()||revision!==ticket)return;
      session.sequence=edit;
      show(time);
    }
    async function apply(keys){
      stop();
      view.frame(cursor,false);
      const edit=await prepare(keys);
      if(!live())throw Error('时间线已变化，请重新核对');
      const chosen=rows.filter(row=>keys.includes(row.key));
      const retained=options.retainConform?.(chosen.map(row=>row.from));
      const active=chosen.find(row=>sequence[row.track][row.index]===selected);
      const problem=transitions.validate(edit.clips,edit.fps)||window.YukiiReplace?.validate(edit.cutaways||[]);
      if(problem)throw Error(problem);
      close();
      data=edit;
      if(active)selected=data[active.track][active.index];
      commit(savedTime,retained);
      notify(branch?'已将 '+chosen.length+' 处片段切换到「'+branch.name+'」，可一次撤销':
        '已同步 '+chosen.length+' 处画布版本，可一次撤销');
    }
    function close(){
      if(takeReview!==session)return;
      stop();
      probe?.abort();
      takeReview=null;
      holder.replaceWith(screen);
      view?.close();
      fitScreen();
      seek(savedTime);
    }
    function locate(row){
      if(!live())return;
      close();
      options.locate?.(row.targetNodeId??row.originNodeId);
    }
    stop();
    takeReview=session;
    screen.replaceWith(holder);
    try{
      view=window.YukiiConform.open({host,rows,screen,fps:rate,frameCount:frameCount(),
        preview:choose,transport,apply,cancel:close,locate,branchName:branch?.name});
      fitScreen();
    }catch(err){
      close();
      notify(err.message);
    }
  }

  function reviewTakes(clip){
    if(takeReview||dragging||selected!==clip||!captionsReady()||options.canEdit?.()===false)return;
    if(captureTask)return notify('请等待当前取帧结束或先取消提取');
    const items=takesFor(clip),original=items.find(v=>sameAsset(clip,v));
    if(!original)return notify('来源已变化，请重新选择片段');
    const plan=window.YukiiTakePlan,clips=data.clips,rate=data.fps;
    const {first,end}=plan.range(clips,clip,rate);
    const count=plan.targets(clips,clip,true).length;
    const savedTime=cursor,slot=clips.indexOf(clip),ticket=generation;
    const holder=document.createElement('div');
    const checked=new Map();
    let controller,choice,all=false,loop=true,busy=false,warning='',view;
    const session={close,frame:tick,transport,error:mediaFailed,clips};
    const live=()=>takeReview===session&&ticket===generation;
    const position=()=>clamp(frameIndex(frameCount()),first,end-1);
    function update(){
      if(!live())return;
      view.update({first,end,index:position(),playing,loop,busy,error:warning,
        canApply:!!choice&&!busy&&!warning&&session.clips!==clips});
    }
    function show(index){
      cursor=clamp(index,first,end-1)/rate;
      preview();
      update();
    }
    function mediaFailed(){
      if(!live())return;
      warning='无法预览当前画面，请检查素材';
      update();
    }
    function tick(time){
      if(time>=end/rate){
        if(!loop){
          stop();
          show(end-1);
          return;
        }
        pauseMedia();
        const span=(end-first)/rate;
        const offset=span*Math.floor((time-first/rate)/span);
        startTime+=offset*1000;
        time-=offset;
      }
      cursor=Math.max(first/rate,time);
      preview();
      update();
      if(playing)raf=requestAnimationFrame(frame);
    }
    function transport(action,value){
      if(!live())return;
      if(action==='loop'){loop=value;update();return;}
      if(busy)return;
      if(action==='play'&&!playing){
        if(position()===end-1)cursor=first/rate;
        playPause();
        return;
      }
      stop();
      const index=position();
      if(action==='seek'&&Number.isFinite(value))show(value);
      else if(action==='prev'||action==='next')show(index+(action==='prev'?-1:1));
      else show(index);
    }
    async function choose(id,linked,originalOnly){
      if(!live())return;
      stop();
      const index=position();
      controller?.abort();
      controller=new AbortController();
      const {signal}=controller;
      const candidate=items.find(v=>v.id===id);
      all=linked;
      choice=null;
      warning='';
      session.clips=clips;
      busy=false;
      if(originalOnly||!candidate||candidate===original){show(index);return;}
      try{
        if(!checked.has(id)){
          busy=true;
          show(index);
          const duration=await probeMedia(candidate,signal);
          if(!live()||signal.aborted)return;
          checked.set(id,duration);
        }
        session.clips=plan.plan(clips,clip,candidate,all,checked.get(id));
        choice=candidate;
      }catch(e){
        if(!live()||signal.aborted)return;
        warning=e.message;
      }
      busy=false;
      show(index);
    }
    function apply(){
      if(!live()||busy||warning||!choice)return;
      const current=takesFor(clip).find(v=>v.id===choice.id);
      if(data.clips!==clips||selected!==clip||options.canEdit?.()===false||
         current?.url!==choice.url||current.kind!==choice.kind){
        warning='来源或时间线已变化，请关闭后重新选片';
        update();
        return;
      }
      const edited=session.clips;
      close();
      data.clips=edited;
      selected=edited[slot];
      commit(savedTime);
    }
    function close(){
      if(!live())return;
      stop();
      controller?.abort();
      takeReview=null;
      holder.replaceWith(screen);
      view.close();
      fitScreen();
      seek(savedTime);
    }
    stop();
    view=window.YukiiTakeReview.open({host,items,count,clip,clips,rate,slot,sourceEnd,
      original:original.id,selected:original.id,
      current:resolveSource(clip)?.id,choose,transport,apply,cancel:close});
    takeReview=session;
    // Move the live compositor into the dialog. The timeline and export
    // snapshots keep their original clip array until the user applies.
    screen.replaceWith(holder);
    view.mount.append(screen);
    fitScreen();
    const index=frameIndex(frameCount());
    show(index>=first&&index<end?index:first);
  }
  function cancelCapture(){
    captureTask?.abort();
    captureTask=null;
    refreshCapture=null;
  }
  function frameActions(c,index){
    const buttons=append(inspector,'div','tl-frames');
    const current=append(buttons,'button','','提取当前帧');
    const tail=append(buttons,'button','','用尾帧续拍');
    current.dataset.action='capture';
    tail.dataset.action='continue';
    const span=timing().spans[index], snapped=data.clips.some(item=>item.transition||item.camera);
    const offset=snapped?span.first/data.fps:at(index);
    const outPoint=snapped?span.endFrame/data.fps:until(index);
    const inside=()=>cursor+.5e-6>=offset&&(cursor+.5e-6<outPoint||(index===data.clips.length-1&&cursor===total()));
    let pending;
    function refresh(){
      const canRead=inside();
      current.disabled=pending?pending!==current:!canRead;
      tail.disabled=!!pending&&pending!==tail;
      current.title=pending===current?'取消提取':canRead?'按源视频尺寸提取 PNG':'请将播放头移入所选视频片段';
      tail.title=pending===tail?'取消提取':'以剪辑尾帧创建图生视频分支';
    }
    refreshCapture=refresh;
    refresh();
    async function extract(button,continueShot){
      if(captureTask){captureTask.abort();return;}
      if(!continueShot&&!inside())return notify('请将播放头移入所选视频片段');
      stop();
      const controller=captureTask=new AbortController();
      const {signal}=controller, ticket=generation, clip=clone(c);
      const valid=()=>!signal.aborted&&captureTask===controller&&ticket===generation&&
        options.projectKey?.()===projectKey&&selected===c&&!host.hidden;
      const label=button.textContent;
      pending=button;
      button.textContent='取消提取';
      refresh();
      try{
        const start=c.start, end=Math.min(sourceEnd(c),c.sourceDuration??Infinity);
        const requested=continueShot?Infinity:sourceTime(c,Math.max(0,cursor-offset));
        const {blob,time}=await window.YukiiFrames.capture(c.url,requested,{start,end,signal});
        if(valid())await options.onFrame(blob,{clip,time,continueShot,signal});
      }catch(err){
        if(valid())notify(err.message||'提取画面失败');
      }finally{
        if(captureTask===controller){
          captureTask=null;
          pending=null;
          button.textContent=label;
          refresh();
        }
      }
    }
    current.onclick=()=>extract(current,false);
    tail.onclick=()=>extract(tail,true);
  }
  function speedLabel(rate){
    return Number(rate.toFixed(4))+'×';
  }
  function speedControl(heading,c,index){
    const control=append(heading,'select','tl-speed');
    control.setAttribute('aria-label','播放速度');
    control.title='播放速度 · 保留原始素材区间，调整时间线时长';
    const old=speedOf(c);
    const rates=[...new Set([.25,.5,.75,1,1.25,1.5,2,3,4,old])].sort((a,b)=>a-b);
    for(const rate of rates)control.add(new Option(speedLabel(rate),rate));
    control.title+=' · 源区间 '+round(c.start)+' – '+sourceEnd(c)+' 秒';
    control.value=String(old);
    control.onchange=()=>{
      const speed=Number(control.value);
      if(speed===old)return;
      const duration=round(c.duration*old)/speed;
      const cap=available(c);
      if(round(duration)<.05||round(duration)>cap){
        control.value=String(old);
        return notify(round(duration)<.05?'变速后片段不足 0.05 秒，请降低速度':'变速后将超过 10 分钟，请先修剪片段');
      }
      const audio=c.kind==='audio';
      const offset=audio?c.at:at(index), end=audio?round(c.at+c.duration):until(index);
      const inside=cursor>=offset&&cursor<end;
      const next=inside?offset+(cursor-offset)*old/speed:
        c===data.clips.at(-1)&&cursor===end?offset+duration:offset;
      c.duration=clamp(duration,.05,cap);
      fitFades(c);
      c.speed=speed;
      commit(next);
      if(audio&&round(c.at+c.duration)>total())notify('成片时长由画面决定，斜线区域的音频不会导出');
    };
  }
  // The editor owns a draft. Only validated, explicitly saved cues enter history.
  // Keep millisecond timestamps in the editor and SRT. Seek, draw and
  // warn about clipped tails on the actual output frame boundaries.
  const beyondPicture=end=>captions.frameAt(end,data.fps)>frameCount();
  function captionTime(cue){
    const first=captions.frameAt(cue.start,data.fps);
    const t=first/data.fps;
    return first<frameCount()&&t<cue.end?t:cue.start;
  }
  function previewCaption(edit=data,t){
    if(!captions)return;
    if(t==null)t=frameCount()&&cursor<=total()?frameIndex(frameCount())/data.fps:cursor;
    const active=c=>!edit.captionsHidden&&c&&c.start<=t&&t<c.end;
    const draft=edit===data&&captionEdit?.preview;
    const cue=active(draft)?draft:edit.captions?.find(c=>active(c)&&(!draft||c!==captionEdit.original));
    const key=cue&&JSON.stringify([cue.id,cue.text,cue.position,cue.style,edit.width,edit.height]);
    if(drawnCaption===key)return;
    overlay.hidden=!cue;
    captions.draw(overlay,cue||null,edit.width,edit.height);
    drawnCaption=key;
  }
  function drawCaptionTrack(){
    if(!captions)return;
    const list=cues(), beyond=beyondPicture(captionEnd()), info=$('.tl-caption-info');
    action('exportSrt').disabled=!list.length;
    action('retime').hidden=!list.length||!window.YukiiRetime||!window.YukiiRetimePlan;
    const toggle=action('toggleCaptions');
    toggle.hidden=!list.length;
    toggle.textContent=data.captionsHidden?'显示字幕':'隐藏字幕';
    lane.classList.toggle('tl-muted',!!data.captionsHidden);
    out.title=data.captionsHidden&&list.length?'字幕已隐藏，将导出无字幕版':'导出 MP4';
    action('addCaption').disabled=list.length>=64;
    info.textContent=beyond?'超出成片':list.length?list.length+' / 64':'';
    info.classList.toggle('tl-warning',beyond);
    info.title=beyond?'斜线部分不会导出到视频，SRT 保留完整字幕':'字幕条数';
    lane.hidden=!list.length;
    lane.replaceChildren();
    for(const cue of list){
      const item=append(lane,'button','tl-caption',cue.text);
      item.dataset.id=cue.id;
      item.style.left=cue.start*scale+'px';
      item.style.width=Math.max(3,(cue.end-cue.start)*scale-1)+'px';
      item.title=cue.start.toFixed(3)+' – '+cue.end.toFixed(3)+' 秒 · '+cue.text;
      item.setAttribute('aria-pressed',String(cue===captionEdit?.original));
      item.onclick=()=>editCaption(cue);
    }
    if(beyond)append(lane,'div','tl-beyond').style.left=frameCount()/data.fps*scale+'px';
  }
  function showCaption(cue){
    scroller.scrollTop=0;
    const pos=cue.start*scale;
    if(pos<scroller.scrollLeft||pos>scroller.scrollLeft+scroller.clientWidth-20){
      scroller.scrollLeft=Math.max(0,pos-scroller.clientWidth/4);
    }
    if(beyondPicture(cue.end))notify('字幕超出成片，斜线部分不会导出到视频');
  }
  function editCaption(cue,original=cue){
    if(!captionsReady())return;
    stop();
    selected=null;
    captionEdit={original,draft:{...cue}};
    drawProps();drawTracks();seek(captionTime(cue));
    showCaption(cue);
    if(!original)$('.tl-caption-text').focus({preventScroll:true});
  }
  function watchRetime(edit,{first,last,batchStart=null}){
    const holder=document.createElement('div'),saved=cursor,rate=data.fps;
    const before=timing(),after=transitions.measure(edit.clips,rate);
    const rough=batchStart!==null;
    if((!rough&&!before.frames)||!after.frames)throw Error('没有可试播的主轨画面');
    let view,requested;
    const session={close,transport,frame:tick,sequence:edit,timing:after,
      error(){view?.error('无法解码此处的媒体，请检查素材');}};
    const position=()=>frameIndex(session.timing.frames);
    function render(time){
      cursor=time;
      preview();
      view.frame(position(),playing,session.sequence===edit);
    }
    function tick(time){
      if(time>=session.timing.frames/rate){
        stop();
        return render((session.timing.frames-1)/rate);
      }
      render(time);
      if(playing)raf=requestAnimationFrame(frame);
    }
    function transport(action,value){
      if(takeReview!==session)return;
      const index=position();
      if(action==='version'){
        if(rough)return;
        stop();
        // Retain the requested frame when the shorter version has to
        // clamp, so switching back restores a newly extended tail.
        requested??=index;
        session.sequence=value?edit:data;
        session.timing=value?after:before;
        render(Math.min(requested,session.timing.frames-1)/rate);
        return;
      }
      requested=null;
      if(action==='play'&&!playing){
        if(index===session.timing.frames-1)cursor=(batchStart??0)/rate;
        return playPause();
      }
      stop();
      const target=action==='seek'?value:action==='next'?index+1:action==='prev'?index-1:index;
      render(clamp(target,0,session.timing.frames-1)/rate);
    }
    function close(){
      if(takeReview!==session)return;
      stop();
      takeReview=null;
      holder.replaceWith(screen);
      view?.close();
      if(rough){
        host.classList.remove('tl-rehearse');
        for(const sound of edit.audio.slice(data.audio.length))discardVoice(sound.id);
        if(host.hidden){
          discardIncoming();
          clearLayer(primary);
          layers?.clear();
          cutawayView?.clear();
          cursor=saved;
          return;
        }
      }
      fitScreen();
      seek(saved);
    }
    stop();
    takeReview=session;
    screen.replaceWith(holder);
    try{
      if(rough&&host.hidden)host.classList.add('tl-rehearse');
      view=window.YukiiRetimePlayer.open({host,screen,original:data,edit,first,last,transport,cancel:close,rough});
      fitScreen();
      const at=captions.frameAt(edit.captions[first].start,rate);
      render(clamp(batchStart??at-Math.round(rate/2),0,after.frames-1)/rate);
      if(position()<after.frames-1)transport('play');
      return session;
    }catch(e){close();throw e;}
  }
  action('retime').onclick=()=>{
    if(retimeDialog||takeReview||usageReview||dragging||!cues().length||
       !captionsReady()||options.canEdit?.()===false)return;
    if(captureTask||pendingBatch||pendingAdds)return notify('请等待取帧或入轨完成');
    stop();
    const original=checkpoint, owner=projectKey, sequence=clone(data);
    const active=cues().indexOf(captionEdit?.original);
    let rehearsal;
    function prepare(settings){
      if(!retimeDialog||takeReview||checkpoint!==original||owner!==options.projectKey?.()||
         dragging||pendingBatch||pendingAdds||captureTask||hasDraft()||options.canEdit?.()===false)
        throw Error('时间线已变化，请重新打开字幕校时');
      const {sequence:edit,changed}=window.YukiiRetimePlan.plan(data,settings);
      if(!changed)throw Error('字幕和镜头时间没有变化');
      const problem=transitions.validate(edit.clips,edit.fps)||window.YukiiReplace?.validate(edit.cutaways||[]);
      if(problem)throw Error(problem);
      return edit;
    }
    function watch(settings){
      rehearsal=watchRetime(prepare(settings),settings);
    }
    function apply(settings){
      const edit=prepare(settings);
      const {first,last,clipStart}=settings;
      const cue=edit.captions[active>=first&&active<=last?active:first];
      data=edit;
      selected=null;
      captionEdit={original:cue,draft:{...cue}};
      commit(captionTime(cue));
      showCaption(cue);
      notify('已校时 '+(last-first+1)+' 条字幕'+(clipStart==null?'':'并同步主轨镜头')+'，可一次撤销');
      return true;
    }
    retimeDialog=window.YukiiRetime.open({sequence,cursor,active:active<0?null:active,apply,watch,
      onClose(){rehearsal?.close();retimeDialog=null;}});
  };
  action('toggleCaptions').onclick=()=>{
    if(!cues().length||dragging||!captionsReady()||options.canEdit?.()===false)return;
    if(data.captionsHidden)delete data.captionsHidden;
    else data.captionsHidden=true;
    commit();
    notify(data.captionsHidden?'字幕已隐藏，MP4 将不带字幕，仍可导出 SRT':'字幕已显示，MP4 将带字幕');
  };
  action('addCaption').onclick=()=>{
    if(dragging||!captions||options.canEdit?.()===false)return;
    // Start at the playhead, advancing past occupied intervals to the next gap.
    let start=displayTime(cursor), end=limit;
    for(const cue of cues()){
      if(cue.end<=start)continue;
      if(displayTime(cue.start-start)>=.05){end=cue.start;break;}
      start=cue.end;
    }
    if(displayTime(end-start)<.05)return notify('播放头之后没有空余时段，请移到更早的位置');
    if(displayTime(total()-start)>=.05)end=Math.min(end,displayTime(total()));
    editCaption({id:crypto.randomUUID(),start,end:Math.min(end,displayTime(start+2)),
      text:'',position:'bottom',style:'plain'},null);
  };
  function captionForm(edit){
    const form=append(inspector,'div','tl-caption-form');
    form.innerHTML=[
      '<textarea class="tl-caption-text" rows="2" aria-label="字幕文本" placeholder="输入字幕，最多 2 行、100 字"></textarea>',
      '<label>开始 (秒)<input type="number" class="tl-caption-start" min="0" max="600" step="0.001"></label>',
      '<label>结束 (秒)<input type="number" class="tl-caption-end" min="0" max="600" step="0.001"></label>',
      '<label>位置<select class="tl-caption-position"><option value="top">顶部</option><option value="middle">居中</option><option value="bottom">底部</option></select></label>',
      '<label>样式<select class="tl-caption-style"><option value="plain">白字</option><option value="box">底框</option><option value="gold">金色</option></select></label>',
      '<div class="tl-caption-actions"><button data-action="saveCaption" title="保存字幕 (Ctrl + Enter)">保存字幕</button>',
      '<button data-action="cancelCaption">取消</button><button data-action="deleteCaption" aria-label="删除字幕">删除</button></div>',
    ].join('');
    const text=$('.tl-caption-text'), start=$('.tl-caption-start'), end=$('.tl-caption-end');
    const position=$('.tl-caption-position'), style=$('.tl-caption-style');
    text.value=edit.draft.text;
    start.value=Number.isFinite(edit.draft.start)?edit.draft.start:'';
    end.value=Number.isFinite(edit.draft.end)?edit.draft.end:'';
    position.value=edit.draft.position;style.value=edit.draft.style;
    function read(){
      edit.draft={id:edit.draft.id,start:start.valueAsNumber,end:end.valueAsNumber,
        text:text.value,position:position.value,style:style.value};
      const cue={...edit.draft,text:text.value.trim()};
      const next=cues().filter(c=>c!==edit.original).concat(cue).sort((a,b)=>a.start-b.start);
      if(start.validity.stepMismatch||end.validity.stepMismatch)throw Error('字幕时间最多保留三位小数');
      captions.validate(next);
      return {cue,next};
    }
    form.oninput=()=>{
      try{edit.preview=read().cue;}catch{edit.preview=null;}
      edit.dirty=edit.original?Object.keys(edit.draft).some(k=>edit.original[k]!==edit.draft[k]):!!edit.draft.text.trim();
      form.classList.toggle('is-dirty',edit.dirty);
      previewCaption();
    };
    form.classList.toggle('is-dirty',!!edit.dirty);
    const save=action('saveCaption');
    save.onclick=()=>{
      if(edit!==captionEdit||options.canEdit?.()===false)return;
      try{
        const {cue,next}=read();
        const caret=text.selectionStart;
        captionEdit={original:cue,draft:{...cue}};
        const changed=JSON.stringify(cues())!==JSON.stringify(next);
        data.captions=next;
        if(changed)commit(captionTime(cue));
        else draw(captionTime(cue));
        showCaption(cue);
        const field=$('.tl-caption-text');
        field.focus({preventScroll:true});field.setSelectionRange(caret,caret);
      }catch(err){notify(err.message);}
    };
    action('cancelCaption').onclick=()=>{
      captionEdit=null;
      drawProps();drawTracks();seek(cursor);
      scroller.focus({preventScroll:true});
    };
    const remove=action('deleteCaption');
    remove.hidden=!edit.original;
    remove.onclick=()=>{
      if(!edit.original||edit!==captionEdit||options.canEdit?.()===false)return;
      data.captions=cues().filter(c=>c!==edit.original);
      if(!data.captions.length){delete data.captions;delete data.captionsHidden;}
      captionEdit=null;commit();
      scroller.focus({preventScroll:true});
    };
    form.onkeydown=e=>{
      if(!e.isComposing&&(e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='s')return;
      e.stopPropagation();
      if(e.isComposing)return;
      if((e.metaKey||e.ctrlKey)&&e.key==='Enter'){e.preventDefault();save.click();}
      if(e.key==='Escape'){e.preventDefault();action('cancelCaption').click();}
    };
  }
  async function importSrt(file){
    if(!file||!captions||options.canEdit?.()===false)return false;
    const ticket=++importTicket, previous=data.captions;
    const valid=()=>ticket===importTicket&&projectKey===options.projectKey?.()&&options.canEdit?.()!==false;
    try{
      const next=await captions.readSrt(file);
      if(!valid())return false;
      if(previous!==data.captions||dragging)throw Error('时间线正在编辑，请重新导入字幕');
      if((cues().length||captionEdit?.dirty)&&!confirm('替换当前字幕轨？未保存的字幕编辑将丢失。'))return false;
      if(!valid())return false;
      stop();selected=null;data.captions=next;
      delete data.captionsHidden;
      captionEdit={original:next[0],draft:{...next[0]}};
      if(host.hidden)toggle(true);
      commit(captionTime(next[0]));
      showCaption(next[0]);
      notify('已导入 '+next.length+' 条字幕'+(beyondPicture(captionEnd())?'，超出成片部分不会导出到视频':''));
      return true;
    }catch(err){
      if(valid())notify(err.message);
      return false;
    }
  }
  const srtInput=$('.tl-srt-input');
  let pickerGeneration;
  action('importSrt').onclick=()=>{
    pickerGeneration=generation;
    srtInput.click();
  };
  srtInput.onchange=()=>{
    const file=srtInput.files[0];
    srtInput.value='';
    if(pickerGeneration==null||pickerGeneration===generation)importSrt(file);
    pickerGeneration=null;
  };
  srtInput.oncancel=()=>{pickerGeneration=null;};
  const hasDraft=()=>!!(captionEdit?.dirty||cameraEditor?.dirty());
  function captionsReady(save=false){
    if(cameraEditor)return false;
    if(!captionEdit?.dirty)return true;
    if(host.hidden)toggle(true);
    if(save)action('saveCaption').click();
    else{
      notify('请先保存或取消正在编辑的字幕');
      $('.tl-caption-text').focus({preventScroll:true});
    }
    return !hasDraft();
  }
  action('exportSrt').onclick=()=>{
    if(!captionsReady())return;
    try{
      const blob=new Blob([captions.toSrt(cues())],{type:'application/x-subrip;charset=utf-8'});
      const link=document.createElement('a');
      link.download='YukiiFrame.srt';
      link.href=URL.createObjectURL(blob);
      link.click();
      setTimeout(()=>URL.revokeObjectURL(link.href),10000);
    }catch(err){notify(err.message);}
  };
  function transitionControls(c,index){
    const row=append(inspector,'div','tl-blend');
    const type=append(row,'select','tl-transition');
    type.setAttribute('aria-label','入场转场');
    type.title='与上一个画面重叠，原声同时交叉淡化';
    type.add(new Option('转场 · 硬切','cut'));
    for(const [key,name] of Object.entries(transitions.names))type.add(new Option(name,key));
    type.value=c.transition?.type||'cut';
    const limitFor=clip=>clip.duration-minDuration(clip)+transitions.overlap(c);
    const max=Math.min(5,round(Math.min(limitFor(c),limitFor(data.clips[index-1]))));
    const input=append(row,'input','tl-transition-duration');
    Object.assign(input,{type:'number',min:'.1',max:String(Math.max(.1,max)),step:'any',disabled:!c.transition});
    input.setAttribute('aria-label','转场时长 (秒)');
    input.title='与上一画面重叠的时间，最多 '+Math.max(0,max)+' 秒';
    input.value=String(c.transition?.duration??Math.min(.5,Math.max(.1,max)));
    append(row,'span','','秒');
    const view=append(row,'button','tl-transition-preview','看中点');
    view.title='定位到转场中间帧';
    view.disabled=!c.transition;
    const focus=()=>{
      stop();seek(middle(index));
      scroller.scrollLeft=Math.max(0,cursor*scale-scroller.clientWidth/2);
    };
    view.onclick=focus;
    function update(){
      if(type.value==='cut'){
        delete c.transition;
        commit(at(index));
        return;
      }
      const duration=round(input.valueAsNumber);
      if(!Number.isFinite(duration)||duration<.1||duration>max){
        type.value=c.transition?.type||'cut';
        input.value=c.transition?.duration??.5;
        return notify(max<.1?'相邻画面太短，无法加入转场':'转场时长应为 0.1 至 '+max+' 秒');
      }
      if(c.transition?.type===type.value&&c.transition.duration===duration)return;
      c.transition={type:type.value,duration};
      commit(middle(index));
    }
    type.onchange=input.onchange=update;
  }
  function openCamera(c,index){
    if(cameraEditor||dragging||!captionsReady()||options.canEdit?.()===false)return;
    if(pendingBatch||pendingAdds)return notify('请等待本批素材入轨后再编辑构图');
    stop();
    const owner=generation;
    const span=timing().spans[index];
    const frames=span.endFrame-span.first;
    if(frames<1)return notify('片段不足一帧，请延长片段或提高帧率');
    cameraEditor=camera.open({
      clip:clone(c),width:data.width,height:data.height,fps:data.fps,frames,
      dismiss(){cameraEditor=null;},
      save(keys){
        if(generation!==owner||data.clips[index]!==c||options.projectKey?.()!==projectKey||
           options.canEdit?.()===false)return notify('项目已变更，未应用构图');
        if(c.fit==='cover'&&JSON.stringify(c.camera??null)===JSON.stringify(keys))return;
        c.fit='cover';
        if(keys)c.camera=keys;
        else delete c.camera;
        commit(cursor>=at(index)&&cursor<until(index)?cursor:at(index));
      }
    });
  }
  function drawProps(){
    cancelCapture();
    inspector.replaceChildren();
    if(captionEdit)return captionForm(captionEdit);
    const c=selected;
    if(!c){
      append(inspector,'strong','','剪辑参数');
      append(inspector,'small','','选中片段编辑参数，拖动两端修剪时长。');
      const hints=append(inspector,'div','tl-hints');
      for(const [text,key] of [['逐帧查看','← →'],['跳转与书签','G'],['拖动时取消吸附','Alt'],['取消拖动','Esc']]){
        append(hints,'span','',text);
        append(hints,'kbd','',key);
      }
      return;
    }
    if(isCutaway(c)&&cutawayView){
      cutawayView.edit({
        panel:inspector,item:c,items:cutaways(),fps:data.fps,
        commit:t=>{if(isCutaway(c)&&selected===c)commit(t);},
        seek(t){stop();seek(t);revealCursor();},
        remove(){
          if(!isCutaway(c))return;
          data.cutaways=cutaways().filter(other=>other!==c);
          if(!cutaways().length)delete data.cutaways;
          selected=null;commit();
        },
        replace:()=>options.pickCutaway?.(c),
        locate:resolveSource(c)?.url?()=>options.locate(c.originNodeId):null,
        mark(){
          const {first,end:until}=window.YukiiReplace.bounds(c,data.fps,cutaways());
          const end=Math.min(frameCount(),until);
          if(end<=first)return notify('这个镜头在当前成片范围内没有可标记的帧');
          data.workArea={first,end};commit(first/data.fps);revealCursor();
        }
      });
      usageButton($('.tl-cutaway-title'),c);
      return;
    }
    if(isOverlay(c)&&layers){
      const list=overlays(), index=list.indexOf(c);
      const track=laneOf(c),rows=videoRows();
      if(lockedLayer(c)){
        append(inspector,'strong','','V'+(track+2)+' 已锁定');
        const controls=append(inspector,'button','vt-open','管理视频轨');
        controls.onclick=()=>manageVideo(track);
        return;
      }
      layers.inspect(inspector,c,list,{
        track:rows[track],trackCount:rows.length,controls:()=>manageVideo(track),
        commit:t=>{if(isOverlay(c)&&selected===c)commit(t);},
        split(){
          const delta=round(cursor-c.at),remaining=round(c.duration-delta);
          if(delta<.05||remaining<.05||delta<(c.fadeIn||0)||remaining<(c.fadeOut||0))
            return notify('请在淡入淡出之外分割，两侧至少保留 0.05 秒');
          if(list.length>=48)return notify('叠加视频最多 48 个片段');
          const start=round((c.start||0)+delta);
          if(c.kind==='video'&&start>86400)return notify('分割后视频入点将超出上限');
          window.YukiiOverlays.materialize(data);
          const next={...c,id:crypto.randomUUID(),at:round(c.at+delta),duration:remaining};
          if(c.kind==='video')next.start=start;
          delete next.fadeIn;
          delete c.fadeOut;
          c.duration=delta;
          list.splice(index+1,0,next);
          selected=next;
          commit(next.at);
        },
        remove(){
          list.splice(index,1);
          if(!list.length)delete data.overlays;
          selected=list[index]||list.at(-1)||null;
          commit();
        },
        move(direction){
          const next=track+direction;
          if(!rows[next])return;
          if(rows[next].locked)return notify('相邻视频轨已锁定，请先解锁');
          if(data.videoTracks?.length)window.YukiiOverlays.reorder(data,track,next);
          else [list[next],list[index]]=[c,list[next]];
          commit();
          revealLayer(c);
        },
        locate:c.originNodeId&&options.locate?()=>options.locate(c.originNodeId):null,
        seek:t=>{stop();seek(t);}
      });
      usageButton($('.tl-overlay-title'),c);
      refreshSources();
      return;
    }
    const audio=c.kind==='audio', list=activeList(), index=list.indexOf(c);
    const heading=append(inspector,'div','tl-heading');
    const title=append(heading,'strong','',c.name||c.kind);
    title.title=title.textContent;
    usageButton(heading,c);
    if(c.kind!=='image')speedControl(heading,c,index);
    if(c.originNodeId&&options.resolve){
      append(inspector,'div','tl-source');
      refreshSources();
    }
    const fields=append(inspector,'div','tl-fields');
    function field(text,key,min,max,multiplier=1,className=''){
      const label=append(fields,'label','',text);
      const input=append(label,'input',className);
      input.type='number';
      input.step=multiplier===1?'any':'1';
      input.min=min;input.max=round(max);
      const previous=c[key]??(key==='volume'?1:0);
      input.value=round(Math.min(max,previous*multiplier));
      input.onchange=()=>{
        const next=clamp(round(Number(input.value)/multiplier),min/multiplier,max/multiplier);
        input.value=round(next*multiplier);
        if(next===previous)return;
        c[key]=next;
        if(key==='start'&&c.sourceDuration)c.duration=Math.min(c.duration,maxDuration(c));
        if(key==='duration'||key==='start')fitFades(c);
        if(key==='fadeIn'||key==='fadeOut'||key==='volume')return commit();
        commit(audio?c.at:at(index));
      };
      return input;
    }
    field('时长 (秒)','duration',minDuration(c),maxDuration(c));
    if(c.kind!=='image')field('入点 (秒)','start',0,
      c.sourceDuration?clamp(c.sourceDuration-minDuration(c)*speedOf(c),0,86400):86400);
    if(audio){
      field('位置 (秒)','at',0,round(limit-c.duration));
    }else{
      const label=append(fields,'label','','画面适配');
      const fit=append(label,'select','tl-fit');
      fit.setAttribute('aria-label','画面适配');
      fit.title=c.camera?'改为完整画面或模糊补边会清除构图，可撤销':'完整画面保留黑边。模糊补边用压暗的原图填满空白。';
      fit.add(new Option('完整画面','contain'));
      fit.add(new Option('裁剪填充','cover'));
      fit.add(new Option('模糊补边','blur'));
      fit.value=fitOf(c);
      fit.onchange=()=>{
        if(fit.value===fitOf(c))return;
        c.fit=fit.value;
        if(c.camera&&c.fit!=='cover'){
          delete c.camera;
          notify('已切换为'+fit.selectedOptions[0].text+'并清除构图，可撤销');
        }
        const start=at(index);
        commit(cursor>=start&&cursor<until(index)?cursor:start);
      };
    }
    field('淡入 (秒)','fadeIn',0,Math.max(0,c.duration-(c.fadeOut||0)),1,'tl-fade-in').title='从黑场或静音渐入，按剪辑后的秒数计算';
    field('淡出 (秒)','fadeOut',0,Math.max(0,c.duration-(c.fadeIn||0)),1,'tl-fade-out').title='渐出到黑场或静音，按剪辑后的秒数计算';
    if(c.kind!=='image')field('音量 (%)','volume',0,100,100,'tl-volume');
    if(c.kind==='video'){
      const label=append(heading,'label','tl-mute','原声静音');
      const check=append(label,'input','');
      check.type='checkbox';check.checked=!!c.muted;
      check.onchange=()=>{c.muted=check.checked;commit()};
    }
    if(!audio&&index>0)transitionControls(c,index);
    const actions=append(inspector,'div','tl-actions');
    if(!audio){
      actions.innerHTML=button('left','前移一位')+button('right','后移一位');
      joinControls(actions,index);
      const {first,last}=editRange(index);
      action('left').disabled=first===0;
      action('right').disabled=last===list.length-1;
      action('left').onclick=()=>moveTo(first-1);
      action('right').onclick=()=>moveTo(last+1);
      const edit=append(actions,'button','tl-camera');
      edit.innerHTML=icon('expand')+'构图';
      edit.setAttribute('aria-label','镜头构图');
      edit.title='镜头构图 · 拖动取景或设置运镜关键帧';
      edit.classList.toggle('is-set',!!c.camera);
      edit.onclick=()=>openCamera(c,index);
    }
    actions.insertAdjacentHTML('beforeend',button('split','在播放头处分割')+button('delete','从时间线移除'));
    action('split').onclick=()=>{
      const delta=round(cursor-(audio?c.at:at(index)));
      if(delta<.05||round(c.duration-delta)<.05)return notify('请将播放头移入所选片段，两侧至少保留 0.05 秒');
      if(!audio&&(delta<round(transitions.overlap(c)+.05)||
          round(c.duration-delta)<round(transitions.overlap(list[index+1])+.05))){
        return notify('请移出转场区，分割点与转场之间至少保留 0.05 秒');
      }
      if(list.length>=(audio?16:64))return notify('已到片段数量上限');
      const next={...c,id:crypto.randomUUID(),duration:Math.max(.05,c.duration-delta)};
      if(c.camera){
        const {first,endFrame,start}=timing().spans[index];
        const left=transitions.nearest((start+delta)*data.fps)-first;
        [c.camera,next.camera]=camera.split(c.camera,endFrame-first,left);
      }
      if(next.kind!=='image')next.start=sourceTime(c,delta);
      if(audio)next.at=round(c.at+delta);
      c.duration=delta;
      delete c.fadeOut;
      delete next.fadeIn;
      delete next.transition;
      fitFades(c);fitFades(next);
      list.splice(index+1,0,next);selected=next;commit();
    };
    action('delete').onclick=()=>{
      stop();voices.delete(c.id);
      list.splice(index,1);
      if(!audio&&index===0&&list.length)delete list[0].transition;
      selected=list[index]||list.at(-1);commit();
    };
    if(c.kind==='video'&&options.onFrame)frameActions(c,index);
  }
  function draw(t=cursor){
    endDrag();
    const sizes=presets.map(([w,h])=>w+' × '+h), choice=data.width+' × '+data.height;
    if(!sizes.includes(choice))sizes.push(choice);
    size.replaceChildren(...sizes.map(v=>new Option(v,v)));
    size.value=choice;
    fps.replaceChildren(...Array.from(new Set([24,25,30,60,data.fps]),v=>new Option(v+' fps',v)));
    fps.value=data.fps;
    drawTracks();drawProps();refreshConform();seek(t);
    out.disabled=exporting||!data.clips.length;
    play.disabled=action('first').disabled=!data.clips.length;
  }
  size.onchange=()=>{[data.width,data.height]=size.value.split(' × ').map(Number);commit()};
  fps.onchange=()=>{data.fps=Number(fps.value);commit()};
  // Rebuild failed decoders without reloading the document or resetting
  // the playhead, zoom, selected clip or undo history.
  function refreshFiles(urls){
    if(![...data.clips,...data.audio,...overlays(),...cutaways()].some(c=>urls.has(c.url)))return;
    stop();
    voices.clear();
    layers?.clear();
    cutawayView?.clear();
    discardIncoming();
    clearLayer(primary);
    previews?.destroy();
    previews=window.YukiiStrips?.create(scroller);
    if(!host.hidden){drawTracks();seek(cursor);}
  }
  function toggle(force){
    retimeDialog?.close();
    markDialog?.close();markDialog=null;
    takeReview?.close();
    usageReview?.close();
    const open=typeof force==='boolean'?force:host.hidden;
    if(!open){composition?.close();areaTools?.clear();replaceDialog?.close();cutawayView?.clear();}
    if(!open){cameraEditor?.close();stop();endDrag();cancelCapture();previews?.clear();discardIncoming();clearLayer(primary);layers?.clear();}
    host.hidden=!open;
    if(open){draw();revealCursor();}
    if(!restoring)options.onVisibility?.(open);
    rememberPosition();
    host.dispatchEvent(new Event('resize'));
  }
  action('close').onclick=()=>toggle(false);
  host.addEventListener('keydown',e=>{
    if(e.target.closest('dialog'))return;
    if(positions&&!host.hidden&&!dragging&&!e.isComposing&&!e.defaultPrevented&&
       !e.ctrlKey&&!e.metaKey&&!e.altKey&&e.key.toLowerCase()==='g'&&
       !e.target.closest('input,textarea,select,[contenteditable],a,video,audio')){
      e.preventDefault();e.stopPropagation();openPositions();return;
    }
    if(!host.hidden&&!dragging&&!e.isComposing&&!e.defaultPrevented&&!e.ctrlKey&&!e.metaKey&&!e.altKey&&
       !e.target.closest('input,textarea,select,[contenteditable],a,video,audio')&&areaTools?.key(e)){
      e.preventDefault();e.stopPropagation();return;
    }
    if(e.key==='ArrowLeft'||e.key==='ArrowRight'){
      if(host.hidden||e.isComposing||e.defaultPrevented||e.ctrlKey||e.altKey||e.metaKey||
         e.target.closest('input,textarea,select,[contenteditable],a,video,audio'))return;
      e.preventDefault();e.stopPropagation();
      stepFrames((e.key==='ArrowLeft'?-1:1)*(e.shiftKey?10:1));
      return;
    }
    if(e.key==='Escape')toggle(false);
    if(e.key===' '&&!e.target.closest('input,button,select,a')){
      e.preventDefault();playPause();
    }
    if(['Delete','Backspace',' '].includes(e.key))e.stopPropagation();
  });
  function load(snapshot,initial){
    boardProbe?.abort();
    rangeAnchor=null;
    // In-project changes can leave the picture track intact. Capture from
    // this tab even if another tab wrote a different resume point.
    const current=initial?.preserve&&frameCount()?
      {...positionPlan.capture(data,frameIndex(frameCount()),selected),open:!host.hidden,zoom}:null;
    retimeDialog?.close();
    restoring=true;
    flushPosition();
    dirtyPosition=null;
    markDialog?.close();markDialog=null;
    takeReview?.close();
    usageReview?.close();
    replaceDialog?.close();
    cutawayView?.clear();
    composition?.close();
    areaTools?.clear();
    cameraEditor?.close();
    generation++;
    importTicket++;
    captionEdit=null;
    cancelBatch();
    addController?.abort();
    addController=new AbortController();
    pendingAdds=null;
    endDrag();
    stop();voices.clear();
    layers?.clear();
    selected=null;
    discardIncoming();
    clearLayer(primary);
    const nextProject=options.projectKey?.();
    // Undo/redo reloads the timeline but should not discard this project's export.
    if(nextProject==null||nextProject!==projectKey){
      previews?.destroy();
      previews=window.YukiiStrips?.create(scroller);
      projectKey=nextProject;
      exportEpoch++;
      download.hidden=true;
      exporting=false;
      busyTools();
      out.innerHTML=icon('export')+'导出 MP4';
    }
    data=clone(snapshot||{});
    data.width ||=1280;data.height ||=720;data.fps ||=24;
    data.clips ||= [];data.audio ||= [];
    for(const c of [...data.clips,...data.audio,...overlays(),...cutaways()]){
      c.start??=0;
      if(c.kind==='audio')c.at??=0;
    }
    scroller.scrollLeft=0;scroller.scrollTop=0;
    zoom=1;
    fitAll=false;
    checkpoint=clone(data);
    const frames=frameCount();
    const saved=initial?.preserve?current:initial&&frames&&!initial.roughcut&&positions?.resume(projectKey?.id);
    const jumped=frames&&initial?.frame!=null;
    const place=saved&&!jumped?positionPlan.resolve(data,saved):null;
    if(Number.isFinite(saved?.zoom))zoom=clamp(saved.zoom,.5,20);
    const index=jumped?Math.min(initial.frame,frames-1):place?.frame??0;
    if(jumped&&index!==initial.frame)notify('指定帧超出当前片长，已定位到最后一帧');
    if(initial){
      const open=initial.open||!!jumped||(saved?!!saved.open:!host.hidden);
      if(open===host.hidden)toggle(open);
    }
    selected=place?.selected??null;
    panelPosition(index);
    restoring=false;
    if(jumped||initial?.open||current||!initial&&projectKey)rememberPosition();
  }
  function durationOf(asset,signal){
    if(asset.kind==='image')return 3;
    if(Number.isFinite(asset.duration)&&asset.duration>0)return asset.duration;
    return new Promise((resolve,reject)=>{
      const m=document.createElement(asset.kind);
      const cancel=()=>finish(0);
      const timeout=setTimeout(cancel,12000);
      function finish(seconds){
        clearTimeout(timeout);
        signal?.removeEventListener('abort',cancel);
        m.onloadedmetadata=m.onerror=null;
        m.removeAttribute('src');m.load();
        if(Number.isFinite(seconds)&&seconds>0)resolve(seconds);
        else reject(Error('无法读取时长，请检查素材是否可在浏览器播放'));
      }
      signal?.addEventListener('abort',cancel,{once:true});
      m.preload='metadata';
      m.onloadedmetadata=()=>finish(m.duration);
      m.onerror=cancel;
      m.src=asset.url;
    });
  }
  function makeClip(asset,seconds,duration){
    const clip={
      id:crypto.randomUUID(),assetId:asset.id,url:asset.url,kind:asset.kind,
      name:asset.name||asset.kind,originNodeId:asset.originNodeId,start:0,duration
    };
    if(asset.kind!=='image')clip.sourceDuration=round(seconds);
    return clip;
  }
  function reveal(clip,offset,added){
    selected=clip;captionEdit=null;
    if(host.hidden)toggle(true);
    commit(offset,added);
    scroller.scrollLeft=Math.max(0,offset*scale-scroller.clientWidth/2);
    scroller.scrollTop=clip.kind==='audio'?scroller.scrollHeight:0;
  }
  function matchGeneratedShots(clips,keepFit=false){
    if(data.clips.length||data.audio.length)return;
    const edit=options.initialVideoEdit?.(clips);
    if(!edit)return;
    const changed=edit.width!==data.width||edit.height!==data.height;
    data.width=edit.width;data.height=edit.height;
    if(!keepFit)for(const {index,fit,crop} of edit.stills){
      const still=clips[index];
      still.fit=fit;
      if(crop)still.camera=[{t:0,...crop}];
    }
    if(changed)notify('已按生成视频匹配 '+edit.width+' × '+edit.height+'，可在时间线更改尺寸');
  }
  function insert(asset,seconds){
    if(!captionsReady())return;
    const audio=asset.kind==='audio';
    const list=audio?data.audio:data.clips;
    if(list.length>=(audio?16:64))return notify('已到片段数量上限');
    const offset=audio&&cursor<total()?cursor:audio?0:total();
    const duration=round(Math.min(seconds,limit-offset));
    if(duration<.05)return notify('时间线最长 10 分钟，每段至少 0.05 秒');
    const clip=makeClip(asset,seconds,duration);
    if(audio)Object.assign(clip,{at:offset,volume:1});
    if(clip.kind==='video')matchGeneratedShots([clip]);
    list.push(clip);
    reveal(clip,offset);
    if(seconds>limit-offset)notify('已将素材裁切到 10 分钟上限');
    else if(audio&&offset+duration>total())notify('成片时长由画面决定，斜线区域的音频不会导出');
  }
  function revealLayer(c){revealVideoTrack(laneOf(c));}
  function revealVideoTrack(index){
    const y=overlayTrack.offsetTop+36*(videoRows().length-1-index);
    scroller.scrollTop=Math.max(0,y-$('.tl-ruler').offsetHeight-4);
  }
  function addCutaway(asset,origin,target){
    if(!cutawayView||replaceDialog||!captionsReady()||options.canEdit?.()===false)return;
    if(!frameCount())return notify('请先添加主画面');
    if(target&&!isCutaway(target))return notify('原镜头已变化，请重新选择');
    if(!asset?.url||!['image','video'].includes(asset.kind))return notify('请选择图片或视频');
    stop();
    const original=checkpoint,owner=projectKey;
    replaceDialog=window.YukiiReplace.open({
      asset,origin,target,sequence:clone(data),frames:frameCount(),index:frameIndex(frameCount()),
      prepare:options.beforeExport,
      apply(values,previous){
        if(original!==checkpoint||owner!==options.projectKey?.()||options.canEdit?.()===false)
          throw Error('时间线已变化，请重新打开替换镜头');
        const clip=Object.assign(makeClip(asset,values.sourceDuration,values.duration),values);
        const list=cutaways().slice();
        if(previous){
          const i=list.findIndex(x=>x.id===previous.id);
          if(i<0)throw Error('原镜头已变化，请重新选择');
          clip.id=previous.id;
          list[i]=clip;
        }else list.push(clip);
        const problem=window.YukiiReplace.validate(list)||transitions.validate(data.clips,data.fps);
        if(problem)throw Error(problem);
        data.cutaways=list;
        const {originNodeId,...media}=asset;
        reveal(clip,clip.at,media);
        scroller.scrollTop=Math.max(0,cutawayTrack.offsetTop-$('.tl-ruler').offsetHeight-6);
        notify('替换镜头已放入独立轨道，原片声音和上方图层保持不变');
      },
      close(){replaceDialog=null;}
    });
  }
  function insertOverlay(asset,seconds,offset,target){
    if(!layers||!captionsReady())return;
    if(overlays().length>=48)return notify('视频轨已达 48 个叠加片段上限');
    if(!target&&videoRows().length>=12)return notify('已有 12 条叠加轨，请点击「视频轨」选择空位');
    let span=total()-offset;
    if(target){
      const {i,lane}=target;
      if(!lane||(data.videoTracks?.[i]??overlays()[i])!==lane||lane.locked)
        return notify('视频轨已变化或锁定，请重新选择');
      for(const c of overlays()){
        if(laneOf(c)!==i||offset>=c.at+c.duration-1e-6)continue;
        if(c.at<offset+.05)return notify('该位置已有片段，请移到空白处再添加');
        span=Math.min(span,c.at-offset);
      }
    }
    const duration=round(Math.min(seconds,span));
    if(duration<.05)return notify('请先添加主画面，并为画中画留出至少 0.05 秒');
    const clip=makeClip(asset,seconds,duration);
    Object.assign(clip,target?{at:offset,x:.5,y:.5,scale:1,opacity:1}:{at:offset,x:.95,y:.93,scale:.32,opacity:1});
    if(target){
      window.YukiiOverlays.materialize(data);
      clip.track=target.i;
    }else if(data.videoTracks?.length)clip.track=data.videoTracks.push({muted:true})-1;
    (data.overlays??=[]).push(clip);
    if(target)window.YukiiOverlays.order(data);
    // A file picked directly from the timeline stays in the media library
    // after its layer is removed. Undoing the insert removes both together.
    const {originNodeId,...media}=asset;
    reveal(clip,offset,media);
    revealLayer(clip);
  }
  function add(asset,asOverlay=false,target){
    const {signal}=addController;
    const active=()=>!signal.aborted&&options.projectKey?.()===projectKey&&options.canEdit?.()!==false;
    if(!active())return;
    if(!asset?.url||!['image','video','audio'].includes(asset.kind))return notify('请先选择可用的图片、视频或音频');
    cancelBatch('已改为添加单个素材，本批镜头未加入');
    if(asOverlay&&asset.kind==='audio')return notify('画中画只支持图片和视频');
    if(asOverlay&&!total())return notify('请先将图片或视频加入主画面轨道');
    const offset=cursor<total()?round(cursor):0;
    const item={...asset}, duration=durationOf(item,signal);
    const apply=seconds=>asOverlay?insertOverlay(item,seconds,offset,target):insert(item,seconds);
    if(!pendingAdds&&typeof duration==='number')return apply(duration);
    // Probe concurrently, but apply each click (or its error) in order. Each
    // successful insert keeps its own undo step, even for a queued still.
    const ready=Promise.resolve(duration).then(
      seconds=>()=>apply(seconds),err=>()=>notify(err.message)
    );
    const task=Promise.all([pendingAdds,ready]).then(([,apply])=>{
      if(active())apply();
    }).finally(()=>{if(pendingAdds===task)pendingAdds=null;});
    pendingAdds=task;
    return task;
  }
  function cancelBatch(message){
    if(!pendingBatch)return;
    pendingBatch.abort();
    pendingBatch=null;
    if(message)notify(message);
  }
  // Require decodable media, even when a caller already has a cached duration.
  function probeMedia(asset,signal){
    return new Promise((resolve,reject)=>{
      const timed=asset.kind!=='image';
      const media=document.createElement(timed?asset.kind:'img');
      const cancel=()=>finish(0);
      const timeout=setTimeout(cancel,12000);
      function finish(seconds){
        clearTimeout(timeout);
        signal.removeEventListener('abort',cancel);
        media.onload=media.onloadeddata=media.onerror=null;
        media.removeAttribute('src');
        if(timed)media.load();
        if(Number.isFinite(seconds)&&seconds>0)resolve(seconds);
        else reject(Error('素材不可用，无法解码，请检查文件、时长和浏览器解码支持'));
      }
      signal.addEventListener('abort',cancel,{once:true});
      media.onerror=cancel;
      if(timed){
        media.preload='auto';
        media.muted=true;
        media.onloadeddata=()=>{
          const usable=asset.kind==='audio'||(media.videoWidth&&media.videoHeight);
          finish(usable?media.duration:0);
        };
      }else media.onload=()=>finish(media.naturalWidth&&media.naturalHeight?3:0);
      media.src=asset.url;
    });
  }
  async function addSegments(asset,segments,fps){
    const h3=asset?.params?.h3===true, frames=h3?asset.params.frames:14;
    if(asset?.kind!=='video'||!Number.isInteger(segments)||segments<2||segments>4||
        !Number.isInteger(fps)||(h3?fps!==24||![5,22,39,56].includes(frames):fps<4||fps>14)){
      notify('缺少有效的续拍段数或源帧率');
      return false;
    }
    return stageVisuals([asset],{segments,fps,frames});
  }
  function splitSequence(asset,seconds,{segments,fps,frames}){
    // Only the first pass contributes its initial frame. Use source-time
    // boundaries so fractional frame lengths never accumulate between cuts.
    const end=i=>(frames+(frames-1)*i)/fps;
    if(Math.abs(seconds-end(segments-1))>.002000001)
      throw Error('视频实际时长与续拍段数不符');
    return Array.from({length:segments},(_,i)=>{
      const start=i?round(end(i-1)):0;
      const stop=i===segments-1?round(seconds):round(end(i));
      const clip=makeClip(asset,seconds,round(stop-start));
      return {...clip,start,name:'第 '+(i+1)+' 段 · '+clip.name};
    });
  }
  function checkVideoAsset(asset){
    if(asset?.kind!=='video'||typeof asset.url!=='string'||
        !/^\/(?:api\/assets\/[a-f0-9]{64}|outputs\/[a-f0-9]{32}\.mp4)$/.test(asset.url))
      throw Error('请选择本机视频素材或生成的视频');
    if((asset.name!=null&&typeof asset.name!=='string')||
       [asset.id,asset.originNodeId].some(v=>v!=null&&(typeof v!=='string'||!v.trim())))
      throw Error('视频名称或来源编号无效');
  }
  // Source seconds are independent of edit FPS. Match the editor's microsecond
  // clock so fractional frame boundaries (e.g. 1/7 s) survive insertion.
  async function addRanges(asset,ranges,signal){
    if(signal!=null&&!(signal instanceof AbortSignal))throw Error('取消信号无效');
    if(signal?.aborted||options.canEdit?.()===false||options.projectKey?.()!==projectKey)return false;
    checkVideoAsset(asset);
    if(!Array.isArray(ranges)||!ranges.length)throw Error('请至少选择一个视频片段');
    if(ranges.length>64)throw Error('画面轨最多容纳 64 个片段');
    const cuts=Array.from(ranges,(range,i)=>{
      const {start,duration}=range??{};
      if(!Number.isFinite(start)||start<0||start>86400||
         !Number.isFinite(duration)||duration<.05-1e-9||duration>limit)
        throw Error('第 '+(i+1)+' 段入点或时长无效，每段应为 0.05 至 600 秒');
      return {start:round(start),duration:round(duration)};
    });
    return stageBatch([asset],{ranges:cuts,signal},null);
  }
  function splitRanges(asset,seconds,ranges){
    const source=round(seconds),last=Math.round(seconds*1000)/1000;
    if(source<.05||source>1e9)throw Error('视频时长无效或不足 0.05 秒');
    return ranges.map(({start,duration},i)=>{
      const end=round(start+duration);
      if(end>round(source+.000001)&&end!==last)throw Error('第 '+(i+1)+' 段超出原视频时长，请调整出点');
      // The displayed end may round up by half a millisecond. Keep a 50ms
      // selection intact by shifting its start back only if strictly needed.
      if(end>source){
        start=Math.min(start,round(source-.05));
        duration=round(source-start);
      }
      return {...makeClip(asset,seconds,duration),start};
    });
  }
  function joinTail(){
    return clone(data.clips.at(-1)??null);
  }
  async function joinShots(settings,signal){
    if(signal!=null&&!(signal instanceof AbortSignal))throw Error('取消信号无效');
    if(signal?.aborted||options.canEdit?.()===false||options.projectKey?.()!==projectKey)return false;
    const {source,take,start,end,skip=0,tailId=null,transition=null}=settings??{};
    checkVideoAsset(source);
    checkVideoAsset(take);
    if(![start,end,skip].every(Number.isFinite)||start<0||start>86400||end>87000||
       skip<0||skip>86400||round(end)-round(start)<.05-1e-9||round(end)-round(start)>limit+1e-9)
      throw Error('原片区间或续拍入点无效，每段应为 0.05 至 600 秒');
    if(tailId!==null&&(typeof tailId!=='string'||!tailId.trim()))throw Error('请重新选择要衔接的末段');
    if(transition!==null&&(transition.type!=='dissolve'||!Number.isFinite(transition.duration)||
       transition.duration<.1||transition.duration>5))throw Error('续拍仅支持 0.1 至 5 秒的叠化');
    const join={start:round(start),end:round(end),skip:round(skip),tailId,
      transition:transition&&{type:'dissolve',duration:round(transition.duration)}};
    return stageBatch([source,take],{join,signal},null);
  }
  function checkTail(join,source){
    if(join?.tailId==null)return;
    const tail=data.clips.at(-1);
    if(tail?.id!==join.tailId||!window.YukiiJoinMatches(tail,source,join.start,join.end))
      throw Error('时间线末段与原片区间不匹配，请重新选择');
  }
  function joinedClip(asset,seconds,join,incoming){
    if(!incoming){
      // A saved source cut may have an old millisecond out-point. Apply
      // exactly the same end-of-file adjustment as the source picker.
      const range={start:join.start,duration:round(join.end-join.start)};
      const [clip]=splitRanges(asset,seconds,[range]);
      if(join.tailId!=null&&(clip.start!==range.start||clip.duration!==range.duration))
        throw Error('原片实际时长与时间线末段不一致，请重新选择');
      return clip;
    }
    const source=round(seconds),start=join.skip;
    if(source>1e9||source<.05)throw Error('续拍视频时长无效或不足 0.05 秒');
    const duration=round(source-start);
    if(duration<.05||duration>limit)throw Error('裁剪后每段应为 0.05 至 600 秒');
    const clip={...makeClip(asset,source,duration),start};
    if(join.transition)clip.transition=join.transition;
    return clip;
  }
  function addMany(assets){return stageVisuals(assets,null);}
  async function stageVisuals(assets,series){
    if(options.canEdit?.()===false||!captionsReady())return false;
    try{return await stageBatch(assets,series,null);}
    catch(err){notify(err.message+'，本批镜头未加入');return false;}
  }
  function captionContext(){
    const offset=total();
    return {offset,audioOffset:cursor<offset?round(cursor):0,fps:data.fps,
      clips:clone(data.clips),captions:clone(cues()),hidden:!!data.captionsHidden};
  }
  // The rough-cut dialog owns error presentation. Explicit cancellation or a
  // project switch is silent and never commits a partially prepared sequence.
  async function assemble(items,settings={}){
    if(!settings||typeof settings!=='object'||Array.isArray(settings))throw Error('粗剪参数无效');
    const {imageDuration=3,fit='contain',signal}=settings;
    if(signal!=null&&!(signal instanceof AbortSignal))throw Error('取消信号无效');
    if(signal?.aborted)return false;
    if(!Number.isFinite(imageDuration)||imageDuration<.05||imageDuration>limit){
      throw Error('每张图片的时长应在 0.05 至 600 秒之间');
    }
    if(!['contain','cover','blur'].includes(fit))throw Error('请选择有效的画面适配方式');
    const transition=settings.transition&&{type:settings.transition.type,duration:settings.transition.duration};
    const {extraCues=null,fitCues=false,motionFit=false,motionFirst=0,motionShots,preview=false}=settings;
    if(motionFit&&fitCues)throw Error('请选择一种字幕配时方式');
    if(preview&&!motionFit)throw Error('试播前请先勾选「按字幕配镜」');
    if(motionFit&&!Array.isArray(motionShots))throw Error('请先核对配镜时长');
    if(fitCues&&transition)throw Error('按字幕配图时请使用硬切');
    const context=extraCues||fitCues||motionFit?settings.captionContext||captionContext():null;
    return stageBatch(items,null,{imageDuration,fit,signal,transition,extraCues,fitCues,context,
      motionFit,motionFirst,motionShots,preview});
  }
  async function stageBatch(assets,series,assembly){
    if(options.canEdit?.()===false||options.projectKey?.()!==projectKey)return false;
    const {ranges,join}=series??{},picked=ranges||join;
    const reuse=join?.tailId!=null;
    const checkDraft=()=>{
      if(picked&&cameraEditor)throw Error('请先保存或取消正在编辑的镜头构图');
      if(join&&(dragging||takeReview||usageReview||replaceDialog||composition))
        throw Error('请先完成当前时间线操作，再加入续拍');
      if(hasDraft())throw Error('请先保存或取消正在编辑的字幕');
    };
    if(pendingBatch||pendingAdds)throw Error('正在读取素材，请等待本次入轨完成');
    if(!Array.isArray(assets)||!assets.length)throw Error(assembly?'请至少选择一个素材':'请先选择图片或视频');
    if(assets.length>(assembly?80:64))throw Error('最多容纳 64 个画面片段和 16 个音频片段');
    if(assembly||picked)checkDraft();
    const allowed=assembly?['image','video','audio']:['image','video'];
    const items=Array.from(assets,(a,i)=>{
      if(!allowed.includes(a?.kind)||typeof a.url!=='string'||!a.url.trim()){
        throw Error('第 '+(i+1)+' 个素材类型或地址无效');
      }
      if(assembly&&[a.id,a.name,a.originNodeId].some(v=>v!=null&&typeof v!=='string')){
        throw Error('第 '+(i+1)+' 个素材信息无效');
      }
      return {...a};
    });
    const soundCount=items.filter(a=>a.kind==='audio').length;
    checkTail(join,items[0]);
    const visualCount=ranges?.length??series?.segments??(items.length-soundCount-Number(reuse));
    if(data.clips.length+visualCount>64)throw Error('画面轨最多容纳 64 个片段');
    if(data.audio.length+soundCount>16)throw Error('音频轨最多容纳 16 个片段');
    const offset=visualCount?total():cursor<total()?round(cursor):0;
    let track;
    const lengths=new Map();
    function checkContext(){
      const context=captionContext();
      if(JSON.stringify(context)!==JSON.stringify(assembly.context))
        throw Error('时间线或字幕已改变，请重新打开快速粗剪');
      return context;
    }
    if(assembly?.context){
      const context=checkContext();
      const plan=window.YukiiCuePlan.plan(items,context,assembly.extraCues);
      if(plan.error)throw Error(plan.error);
      track=plan.track;
      if(assembly.fitCues){
        if(!plan.durations)throw Error(plan.reason);
        items.filter(item=>item.kind==='image').forEach((item,i)=>lengths.set(item,plan.durations[i]));
      }
    }
    const sourceKey=(a,i)=>{
      const source=a.originNodeId&&options.resolve?.(a.originNodeId);
      if(picked){
        // A picked take can still belong to a result showing a different take.
        // A URL alone does not identify a version after bundle deduplication.
        const matches=v=>v?.id===a.id&&v?.kind===a.kind&&v?.url===a.url;
        return a.originNodeId&&a.id&&(matches(source)||options.takes?.(a.originNodeId)?.some(matches))
          ?a.originNodeId:null;
      }
      if(assembly&&a.originNodeId&&options.resolve&&!sameAsset({...a,assetId:a.id},source)){
        throw Error('第 '+(i+1)+' 个素材的来源已变化，请重新选择');
      }
      return JSON.stringify([source?.id,source?.kind,source?.url]);
    };
    const sources=items.map(sourceKey);
    if(picked)items.forEach((item,i)=>{if(!sources[i])delete item.originNodeId;});
    const task=pendingBatch=new AbortController();
    const cancel=()=>{if(pendingBatch===task)cancelBatch();};
    const active=()=>pendingBatch===task&&options.projectKey?.()===projectKey&&options.canEdit?.()!==false;
    const signal=assembly?.signal??series?.signal;
    signal?.addEventListener('abort',cancel,{once:true});
    let staged=new Array(items.length);
    try{
      // Bound concurrent decoders, keeping the caller's order in the staging array.
      let next=0;
      async function worker(){
        while(next<items.length&&!task.signal.aborted){
          const i=next++, asset=items[i];
          try{
            const seconds=await probeMedia(asset,task.signal);
            if(join){
              staged[i]=joinedClip(asset,seconds,join,i===1);
              continue;
            }
            if(series){
              staged=ranges?splitRanges(asset,seconds,ranges):splitSequence(asset,seconds,series);
              return;
            }
            let length=seconds;
            if(assembly&&asset.kind==='image')length=lengths.get(asset)??assembly.imageDuration;
            if(!assembly&&asset.kind==='video')length=asset.duration??seconds;
            if(!Number.isFinite(length)||length<.05||(asset.kind!=='image'&&round(length)>round(seconds))){
              throw Error('时长不足 0.05 秒或超出源文件范围');
            }
            const clip=makeClip(asset,seconds,round(length));
            if(assembly&&asset.kind!=='audio')clip.fit=assembly.fit;
            staged[i]=clip;
          }catch(e){throw Error('第 '+(i+1)+' 项未能加入，'+e.message);}
        }
      }
      await Promise.all(Array.from({length:Math.min(4,items.length)},worker));
      if(!active())return false;
      if(dragging||items.some((asset,i)=>sourceKey(asset,i)!==sources[i])){
        throw Error('正在编辑时间线或镜头来源已变化，请重新选择');
      }
    }catch(err){
      if(active())throw err;
      return false;
    }finally{
      signal?.removeEventListener('abort',cancel);
      cancel();
    }
    if(!assembly&&!picked&&!captionsReady())return false;
    checkDraft();
    if(assembly?.context)checkContext();
    // Even a reused tail was probed. Discard only its staged copy, never
    // replace or modify the original timeline object and its edits.
    checkTail(join,items[0]);
    if(reuse)staged.shift();
    const clips=[], sounds=[];
    let audioEnd=offset;
    for(const clip of staged){
      if(clip.kind==='audio'){
        Object.assign(clip,{at:audioEnd,volume:1});
        audioEnd=round(audioEnd+clip.duration);
        sounds.push(clip);
      }else clips.push(clip);
    }
    if(assembly?.transition){
      for(const c of clips.slice(1))c.transition={...assembly.transition};
    }
    let matched;
    if(assembly?.motionFit){
      // Re-plan from decoded sources. Never write the dialog's cached
      // values if a file changed or the decoder supplied different timing.
      matched=window.YukiiCuePlan.match(clips,assembly.context,assembly.extraCues,
        {first:assembly.motionFirst,transition:assembly.transition??null});
      if(!matched.shots)throw Error(matched.error||matched.reason);
      if(JSON.stringify(matched.shots)!==JSON.stringify(assembly.motionShots))
        throw Error('素材时长已变化，请重新打开快速粗剪并核对配镜');
      for(const [i,shot] of matched.shots.entries()){
        clips[i].duration=shot.duration;
        if(clips[i].kind==='video'&&shot.speed!==1)clips[i].speed=shot.speed;
      }
    }
    const proposed=[...data.clips,...clips];
    const visualEnd=round(transitions.measure(proposed,data.fps).duration);
    if(Math.max(visualEnd,audioEnd)>limit)
      throw Error(picked?'加入后将超过 10 分钟，请缩短或减少片段':'加入后将超过 10 分钟，请减少素材或缩短图片时长');
    const problem=transitions.validate(proposed,data.fps)||window.YukiiReplace?.validate(cutaways());
    if(problem)throw Error(problem);
    if(assembly?.preview){
      if(takeReview||usageReview||captureTask||dragging)throw Error('请先完成当前时间线操作');
      const edit={...data,clips:proposed,audio:[...data.audio,...sounds],captions:track||cues()};
      const initial=!data.clips.length&&!data.audio.length&&options.initialVideoEdit?.(clips);
      if(initial){edit.width=initial.width;edit.height=initial.height;}
      const selected=matched.cues.slice(assembly.motionFirst,assembly.motionFirst+clips.length);
      const first=edit.captions.findIndex(c=>c.id===selected[0].id);
      const last=edit.captions.findIndex(c=>c.id===selected.at(-1).id);
      if(first<0||last<first)throw Error('找不到配镜字幕，请重新打开快速粗剪');
      watchRetime(edit,{first,last,batchStart:matched.shots[0].firstFrame});
      return false;
    }
    matchGeneratedShots(clips,!!assembly);
    data.clips.push(...clips);
    data.audio.push(...sounds);
    if(track)data.captions=track;
    if(join){
      const last=data.clips.length-1;
      // The clock can be between output frames. Land on the same first
      // visible frame as the compositor, not the final frame of the source.
      reveal(clips.at(-1),join.transition?middle(last):timing().spans[last].first/data.fps);
    }else reveal(clips[0]||sounds[0],offset);
    if(track)notify('已追加 '+assembly.extraCues.length+' 条字幕'+
      (data.captionsHidden?'，字幕轨当前已隐藏':beyondPicture(captionEnd())?'，超出画面的部分不会导出到视频':''));
    else if(sounds.length&&audioEnd>visualEnd)notify('音频已加入，超出画面的部分不会导出到视频');
    return true;
  }
  async function request(path,options){
    const response=await fetch('/api/exports'+path,options);
    if(!response.headers.get('Content-Type')?.includes('json'))throw Error('导出服务无法响应');
    const body=await response.json();
    if(!response.ok)throw Error(body.error||'导出请求失败');
    return body;
  }
  out.onclick=()=>exportMovie(false);
  async function exportMovie(partial){
    if(exporting||!data.clips.length||!captionsReady()||(partial&&!data.workArea))return;
    const ticket=exportEpoch, snapshot=clone(data);
    if(!partial)delete snapshot.workArea;
    const active=()=>ticket===exportEpoch && options.projectKey?.()===projectKey;
    download.hidden=true;
    out.disabled=exporting=true;
    busyTools();
    out.textContent='提交中…';
    try{
      const projectId=await options.beforeExport?.();
      if(!active())return;
      const headers={'Content-Type':'application/json'};
      if(projectId)headers['X-Yukii-Project']=projectId;
      // Rasterized text only travels with this request. The project and its
      // export history keep editable text and times, never encoded PNGs.
      const payload=snapshot.captions?.length&&!snapshot.captionsHidden?
        {...snapshot,captionImages:captions.images(snapshot)}:snapshot;
      let job=await request('',{
        method:'POST',headers,body:JSON.stringify(payload)
      });
      while(active()){
        if(job.status==='error')throw Error(job.error||'导出失败');
        if(job.status==='done'&&job.url){
          download.href=job.url;
          download.hidden=false;
          download.textContent=partial?'下载区间 MP4':'下载 MP4';
          notify((partial?'区间':'')+'导出完成，可下载 MP4'+(job.warning?'。'+job.warning:''));
          await options.onExport?.(job.url,snapshot,projectId,job.warning);
          break;
        }
        if(!job.id||!['queued','running'].includes(job.status))throw Error('无法读取导出任务');
        out.textContent=job.status==='queued'?'排队中…':(partial?'区间 ':'导出 ')+Math.round(100*(job.progress||0))+'%';
        await new Promise(resolve=>setTimeout(resolve,700));
        if(active())job=await request('/'+encodeURIComponent(job.id));
      }
    }catch(err){
      if(active())notify(err.message);
    }finally{
      if(active()){
        exporting=false;
        busyTools();
        out.disabled=!data.clips.length;
        out.innerHTML=icon('export')+'导出 MP4';
      }
    }
  }
  load(null);
  const observer=new ResizeObserver(drawTracks);
  observer.observe(screen);
  observer.observe(scroller);
  return {load,pause:stop,canReplace:()=>!pendingBatch&&!pendingAdds&&!captureTask&&!dragging&&!exporting,
    add,addOverlay:(asset,target)=>add(asset,true,target),addCutaway,addMany,addSegments,addRanges,joinTail,joinShots,
    assemble,captionContext,importSrt,toggle,
    refreshSources,refreshExports,refreshFiles,locateUses,boardTarget,reviewUsage,reviewConform,conformCount,hasBranchClips,flushPosition,captionsReady,hasDraft,isOpen:()=>!host.hidden};
};
