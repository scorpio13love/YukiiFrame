// The controller owns the media and the shared clock. Frame labels and
// restore positions always come from that clock, including partial exports.
const icons={
  swap:'M3 8h18l-4-4M21 16H3l4 4',
  pair:'M2 5h8v14H2zM14 5h8v14h-8z',
  wipe:'M9 5H2v14h7M15 5h7v14h-7M12 2v20',
  first:'M5 5v14M18 5L9 12l9 7Z',last:'M19 5v14M6 5l9 7-9 7Z',
  prev:'M15 6l-6 6 6 6',next:'M9 6l6 6-6 6',
  play:'M6 4l13 8-13 8Z',pause:'M8 5v14M16 5v14',
  close:'M6 6l12 12M18 6L6 18'
};
function el(parent,tag,key,text){
  const node=document.createElement(tag);
  node.className='ec-'+key;
  if(text!=null)node.textContent=text;
  parent.append(node);
  return node;
}
function group(parent,key,label){
  const node=el(parent,'div',key);
  node.setAttribute('role','group');
  node.ariaLabel=label;
  return node;
}
function button(parent,key,text,click,hint=text){
  const node=el(parent,'button',key);
  node.type='button';
  node.title=hint;
  if(!text)node.ariaLabel=hint;
  if(icons[key]){
    const ns='http://www.w3.org/2000/svg';
    const svg=document.createElementNS(ns,'svg'),path=document.createElementNS(ns,'path');
    svg.setAttribute('aria-hidden','true');
    svg.setAttribute('viewBox','0 0 24 24');
    path.setAttribute('d',icons[key]);
    svg.append(path);
    node.append(svg);
  }
  if(text)el(node,'span','label',text);
  node.onclick=click;
  return node;
}
function pressed(button,active){
  if(button.getAttribute('aria-pressed')!==String(active))button.setAttribute('aria-pressed',String(active));
}
function slider(parent,key,label,max){
  const input=el(parent,'input',key);
  input.type='range';
  input.min=0;input.max=max;input.step=1;
  input.ariaLabel=label;
  return input;
}
function clock(seconds){
  const ms=Math.round(seconds*1000);
  return String(Math.floor(ms/60000)).padStart(2,'0')+':'+String(Math.floor(ms/1000)%60).padStart(2,'0')+
    '.'+String(ms%1000).padStart(3,'0');
}
function describe(entry){
  const {workArea:area,width,height,fps}=entry.sequence||{};
  const range=area?'第 '+(area.first+1)+'–'+area.end+' 帧':'全片';
  return width&&height&&fps?width+' × '+height+' · '+fps+' fps · '+range:'剪辑信息不可用';
}

export function openExportDialog({entries,left=0,right=1,controller,restore,close}){
  entries=entries.slice();
  const previous=document.activeElement;
  const dialog=el(document.body,'dialog','dialog');
  dialog.id='exportCompare';
  dialog.setAttribute('aria-labelledby','ec-title');
  let player,plan,frame,closed=false,failed=false,alignment='project',requested=alignment;
  const indices=[left,right],keys=['a','b'],labels=['A','B'];
  const header=el(dialog,'header','header');
  el(header,'strong','title','成片对照').id='ec-title';
  el(header,'span','count','本项目 · '+entries.length+' 条');
  const layout=group(header,'layout','画面对照方式');
  const pair=button(layout,'pair','并排',()=>split(false));
  const wipe=button(layout,'wipe','分界',()=>split(true),'拖动分界线对照 A 和 B');
  button(header,'close','',finish,'关闭成片对照');

  const body=el(dialog,'div','body');
  const choices=el(body,'div','choices');
  const captions=entries.map(({created},i)=>String(i+1).padStart(2,'0')+' · '+
    new Date(created).toLocaleString('zh-CN',{hour12:false}));
  const selectors=keys.map((key,i)=>{
    if(i===1)button(choices,'swap','',exchange,'交换 A 和 B，保留当前对照位置');
    const panel=el(choices,'div','source');
    el(panel,'span','badge',labels[i]);
    const select=el(panel,'select',key);
    select.ariaLabel='选择成片 '+labels[i];
    captions.forEach((text,j)=>{
      const option=new Option(text,String(j));
      option.title=describe(entries[j]);
      select.add(option);
    });
    select.onchange=()=>{
      const value=Number(select.value);
      if(indices[1-i]===value)return exchange();
      indices[i]=value;
      load();
    };
    return {select,spec:el(panel,'span','spec')};
  });
  const stage=el(body,'div','stage');
  const videos=keys.map((key,i)=>{
    const video=el(stage,'video','video-'+key);
    video.muted=true;
    video.playsInline=true;
    video.ariaLabel='成片 '+labels[i];
    return video;
  });
  const divider=slider(stage,'divider','分界线位置',100);
  divider.title='拖动或用方向键移动分界线';
  divider.value=50;
  divider.step='0.1';
  divider.oninput=()=>{
    stage.style.setProperty('--ec-split',divider.value+'%');
    divider.setAttribute('aria-valuetext','左侧 A 占 '+divider.value+'%');
  };
  divider.oninput();
  const handle=el(stage,'div','handle');
  handle.setAttribute('aria-hidden','true');
  function split(enabled){
    stage.classList.toggle('ec-wiping',enabled);
    handle.hidden=divider.hidden=!enabled;
    pressed(pair,!enabled);
    pressed(wipe,enabled);
  }
  split(false);
  const readout=el(body,'div','readout');
  const counters=keys.map((key,i)=>{
    const side=el(readout,'div','counter');
    el(side,'span','badge',labels[i]);
    return {project:el(side,'strong','frame-'+key),local:el(side,'span','local')};
  });

  const tools=el(body,'div','tools');
  const sync=group(tools,'alignment','对齐方式');
  const project=button(sync,'project','原剪辑',()=>load('project'),'按项目时间对齐，仅播放共同的剪辑区间');
  const relative=button(sync,'relative','从片头',()=>load('relative'),'从两个文件的首帧同时开始，播到较短的一侧结束');
  const sound=group(tools,'audio','监听成片声音');
  const audio=[button(sound,'mute','静音',()=>listen(-1)),
    button(sound,'audio-a','听 A',()=>listen(0)),button(sound,'audio-b','听 B',()=>listen(1))];
  const marker=el(tools,'select','marker');
  marker.ariaLabel='跳到镜头或转场中点';
  marker.onchange=()=>{
    if(marker.value!=='')player.seek(Number(marker.value));
    marker.value='';
  };
  const bar=el(body,'div','bar');
  const transport=group(bar,'transport','同步播放控制');
  const first=button(transport,'first','',()=>player.seek(0),'首帧');
  const prev=button(transport,'prev','',()=>player.step(-1),'上一帧（←）');
  const play=button(transport,'play','',()=>player.toggle(),'播放（空格）');
  const next=button(transport,'next','',()=>player.step(1),'下一帧（→）');
  const last=button(transport,'last','',()=>player.seek(plan.frames-1),'末帧');
  const seek=slider(bar,'seek','对齐后的播放位置',0);
  seek.oninput=()=>player.seek(seek.valueAsNumber);
  const timer=el(bar,'div','timer');
  const time=el(timer,'strong','elapsed');
  const duration=el(timer,'span','duration');
  const hint=el(body,'div','hint');
  hint.setAttribute('role','status');
  const alert=el(body,'div','alert');
  const errorText=el(alert,'span','error');
  errorText.setAttribute('role','alert');
  const retry=button(alert,'retry','重试',()=>load());

  const footer=el(dialog,'footer','footer');
  el(footer,'span','note','恢复快照会替换当前时间线，定位到所示项目帧。可撤销。');
  const restores=keys.map((key,i)=>button(footer,'restore-'+key,'恢复 '+labels[i]+' 快照',()=>{
    if(!frame||failed||closed)return;
    try{
      if(restore(entries[indices[i]],frame.sides[i].frame)===true)return finish();
      message('暂未恢复，请检查当前时间线。');
    }catch(e){message(e?.message||'无法恢复剪辑快照。');}
  }));

  function message(text){
    errorText.textContent=text;
    alert.hidden=!text;
    retry.hidden=!failed;
    hint.hidden=!!text;
  }
  function available(){
    const blocked=failed||!frame||!plan;
    for(const control of [...audio,...restores])control.disabled=blocked;
    marker.disabled=blocked||!plan.markers.length;
    play.disabled=seek.disabled=blocked||plan.frames<2;
    first.disabled=prev.disabled=seek.disabled||frame.index===0;
    last.disabled=next.disabled=seek.disabled||frame.index===plan.frames-1;
  }
  function audioSelection(i){
    audio.forEach((node,j)=>pressed(node,j===i+1));
  }
  function listen(i){
    player.audio(i);
    audioSelection(i);
  }
  function showPlay(playing){
    if(play.getAttribute('aria-pressed')===String(playing))return;
    pressed(play,playing);
    play.title=play.ariaLabel=playing?'暂停（空格）':'播放（空格）';
    play.querySelector('path').setAttribute('d',playing?icons.pause:icons.play);
  }
  function onError(text){
    if(closed)return;
    failed=!!text;
    if(failed){
      showPlay(false);
      audioSelection(-1);
    }
    message(text||'');
    available();
  }
  function onPlan(nextPlan,mode){
    if(closed)return;
    plan=nextPlan;
    alignment=mode;
    pressed(project,mode==='project');
    pressed(relative,mode==='relative');
    const fallback=requested==='project'&&mode==='relative';
    hint.classList.toggle('ec-fallback',fallback);
    hint.textContent=fallback?'原剪辑区间没有重叠，已从两段成片的片头对齐。':
      mode==='project'?'按项目时间对齐，仅播放两段成片的重叠区间。':'从各自片头对齐，播放到较短的成片结束。';
    duration.textContent=' / '+clock(plan.duration);
    seek.max=plan.frames-1;
    marker.replaceChildren(new Option('跳到镜头 / 转场',''));
    for(const item of plan.markers)marker.add(new Option(item.label,String(item.index)));
    available();
  }
  function onFrame(nextFrame){
    if(closed)return;
    const changed=!frame||frame.index===0||nextFrame.index===0||
      frame.index===plan.frames-1||nextFrame.index===plan.frames-1;
    frame=nextFrame;
    const {index,elapsed,sides,playing}=frame;
    showPlay(playing&&!failed);
    seek.value=index;
    time.textContent=clock(elapsed);
    seek.setAttribute('aria-valuetext',time.textContent);
    sides.forEach(({frame:number,local},i)=>{
      const projectLabel='项目第 '+(number+1)+' 帧';
      const fileLabel='文件第 '+(local+1)+' 帧';
      const {project,local:label}=counters[i];
      if(project.textContent===projectLabel&&label.textContent===fileLabel)return;
      project.textContent=projectLabel;
      label.textContent=fileLabel;
      restores[i].title='恢复 '+labels[i]+' 的完整剪辑快照，定位到'+projectLabel;
    });
    if(changed)available();
  }
  function exchange(){
    const step=frame?.index;
    indices.reverse();
    load();
    if(!failed&&step>0)player.seek(step);
  }
  function load(mode=alignment){
    requested=mode;
    frame=plan=null;
    onError('');
    showPlay(false);
    audioSelection(-1);
    hint.textContent='正在准备对照…';
    marker.replaceChildren(new Option('跳到镜头 / 转场',''));
    seek.max=0;
    duration.textContent='';
    time.textContent='--:--.---';
    selectors.forEach(({select,spec},i)=>{
      select.value=indices[i];
      select.title=captions[indices[i]];
      spec.textContent=spec.title=describe(entries[indices[i]]);
      counters[i].project.textContent='项目帧 —';
      counters[i].local.textContent='';
    });
    try{player.load(indices.map(i=>entries[i]),mode);}
    catch(e){onError(e?.message||'无法读取成片，请重试。');}
  }
  function finish(){
    if(closed)return;
    closed=true;
    try{player?.close();}
    finally{
      dialog.close();
      dialog.remove();
      if(previous?.isConnected)previous.focus({preventScroll:true});
      close?.();
    }
  }
  dialog.onclose=finish;
  dialog.oncancel=e=>{e.preventDefault();finish();};
  dialog.onkeyup=e=>e.stopPropagation();
  dialog.onkeydown=e=>{
    e.stopPropagation();
    if(e.defaultPrevented||e.isComposing||e.altKey||e.ctrlKey||e.metaKey||e.target.tagName==='SELECT')return;
    if(e.key===' '){
      e.preventDefault();
      if(!e.repeat)play.click();
    }else if(e.target!==divider&&(e.key==='ArrowLeft'||e.key==='ArrowRight')){
      e.preventDefault();
      (e.key==='ArrowLeft'?prev:next).click();
    }
  };
  player=controller({videos,onPlan,onFrame,onError});
  dialog.showModal();
  load();
  return {close:finish};
}
