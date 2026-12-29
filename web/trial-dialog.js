import {trialDefaults} from './trial-graph.js';
import {describeJobProgress} from './job-progress.js';
import {request} from './workspace.js';

const steps=['文生图','图生图','图生视频'];
const modes={text:1,remix:2,film:3};
const states={waiting:'等待中',queued:'排队中',running:'运行中',pausing:'暂停中',paused:'已暂停',
  cancelling:'取消中',cancelled:'已取消',failed:'失败',done:'已完成'};
const finished=run=>['done','failed','cancelled'].includes(run.status);

function el(parent,tag,cls,text){
  const item=document.createElement(tag);
  if(cls)item.className=cls;
  if(text!=null)item.textContent=text;
  parent.append(item);
  return item;
}
function button(parent,cls,text,fn){
  const b=el(parent,'button',cls,text);
  b.type='button';
  b.onclick=fn;
  return b;
}
function modelPicker(parent,title,kind){
  const label=el(parent,'label','tr-field');
  el(label,'span',null,title);
  const menu=el(label,'select','tr-'+kind);
  menu.onchange=()=>menu.title=menu.selectedOptions[0].textContent;
  return menu;
}
function setChoices(menu,choices,preferred,empty='暂无可用模型'){
  menu.replaceChildren();
  menu.disabled=!choices.length;
  for(const m of choices)menu.add(new Option(m.label||m.name,m.id));
  if(choices.some(m=>m.id===preferred))menu.value=preferred;
  if(!choices.length)menu.add(new Option(empty,''));
  menu.onchange();
}
function promptField(parent,cls,title,initial){
  const label=el(parent,'label','tr-field');
  const top=el(label,'span','tr-label',title);
  const count=el(top,'small');
  const text=el(label,'textarea',cls);
  text.value=initial;
  text.spellcheck=false;
  text.lang='en';
  text.oninput=()=>{
    const n=Array.from(text.value.trim()).length;
    count.textContent=n+' / 2000';
    text.setAttribute('aria-invalid',String(n<1||n>2000));
  };
  text.oninput();
  return text;
}

// Preserve the player (and its playback position) across progress updates.
function card(parent,index){
  const root=el(parent,'li','tr-step');
  root.dataset.index=index;
  const title=el(root,'h3');
  el(title,'span','tr-number','0'+(index+1));
  title.append(steps[index]);
  const box=el(root,'div','tr-preview');
  const hint=el(box,'span');
  const status=el(root,'span','tr-status');
  const bar=el(root,'progress');
  bar.setAttribute('aria-label',steps[index]+'进度');
  let media;
  function release(){
    if(!media)return;
    media.onerror=null;
    media.pause?.();
    media.removeAttribute('src');
    media.load?.();
    media.remove();
    media=null;
  }
  function update(step,run){
    const state=run.status==='paused'&&step.status==='waiting'?'paused':step.status;
    root.dataset.status=state;
    bar.value=step.status==='done'?1:Math.max(0,Math.min(1,step.progress||0));
    const running=step.status==='running';
    const waiting=running&&run.status==='running'&&step.activity?.stage==='waiting_gpu';
    const stopping=running&&['pausing','cancelling'].includes(run.status);
    status.textContent=step.status==='waiting'&&finished(run)?'未执行':
      waiting?'等待显卡':stopping?states[run.status]:
      states[state]+(running?' · '+Math.floor(bar.value*100)+'%':'');
    const video=index===2;
    const job=step.results?.at(-1)?.job;
    const url=video?job?.video_url:job?.image_url;
    const allowed=video?/^\/outputs\/[a-f0-9]{32}\.mp4$/:/^\/outputs\/[a-f0-9]{32}\.png$/;
    if(step.status!=='done'||typeof url!=='string'||!allowed.test(url)){
      release();
      hint.hidden=false;
      hint.textContent=step.status==='done'?(step.results?'没有可预览的结果':'正在读取结果…'):
        running&&!waiting&&!stopping?'正在生成…':status.textContent;
      return;
    }
    if(media?.getAttribute('src')===url)return;
    release();
    hint.hidden=true;
    media=el(box,video?'video':'img','tr-media');
    // Only one two-second local clip is shown. Load its first frame without
    // starting playback, even in browsers that stop after reading metadata.
    if(video){media.controls=true;media.preload='auto';media.playsInline=true;media.ariaLabel='试跑视频';}
    else media.alt=steps[index]+'试跑结果';
    media.onerror=()=>{
      release();
      hint.textContent='文件无法预览';
      hint.hidden=false;
    };
    media.src=url;
  }
  return {update,release};
}

export function openTrial({models,preferred={},device,submit,collect,openProject,refresh,onClose}){
  const available=kind=>models.filter(m=>m.ready&&!m.checking&&m.capability===kind);
  const images=available('image');
  let videos,selectedVideo=preferred.video,mode=images.length&&available('video').length?'film':'remix';
  let closed=false,busy=false,timer,pending,run,cards;
  const dialog=el(document.body,'dialog','trial-dialog');
  dialog.setAttribute('aria-label','本机试跑');
  dialog.onkeydown=e=>e.stopPropagation();
  dialog.oncancel=e=>{e.preventDefault();close();};
  dialog.onclose=close;
  const header=el(dialog,'header','tr-header');
  el(header,'h2',null,'本机试跑');
  const chip=el(header,'span','tr-device',typeof device==='string'?device:device?.name);
  chip.hidden=!chip.textContent;
  chip.title=chip.textContent;
  button(header,'tr-close','×',close).ariaLabel='关闭试跑窗口';
  const body=el(dialog,'div','tr-body');
  const intro=el(body,'p','tr-intro');
  el(intro,'strong',null,'新建独立项目，使用本机算力。');
  intro.append('提交后可关闭页面，保持本机服务运行即可。稍后可在「后台任务」收取结果。');
  const form=el(body,'fieldset','tr-setup');
  const choices=el(form,'div','tr-modes');
  choices.setAttribute('role','group');
  choices.setAttribute('aria-label','试跑模式');
  for(const [key,n] of Object.entries(modes)){
    const b=button(choices,'tr-mode','',()=>{mode=key;configure();});
    b.dataset.mode=key;
    el(b,'strong',null,steps[n-1]);
    el(b,'small',null,['1 张图片','2 张图片',''][n-1]);
  }
  const settings=el(form,'div','tr-settings');
  const image=modelPicker(settings,'图片模型','image');
  setChoices(image,images,preferred.image);
  const video=modelPicker(settings,'视频模型','video');
  const seedLabel=el(settings,'label','tr-field');
  el(seedLabel,'span',null,'起始种子');
  const seed=el(seedLabel,'input','tr-seed');
  Object.assign(seed,{type:'number',min:'0',max:'2147483647',step:'1',value:trialDefaults.seed});
  const prompts=el(form,'div','tr-prompts');
  const prompt=promptField(prompts,'tr-prompt','01　文生图提示词',trialDefaults.prompt);
  const variation=promptField(prompts,'tr-variation','02　图生图提示词',trialDefaults.variation);
  const results=el(body,'ol','tr-results');
  results.hidden=true;
  const notes=el(body,'p','tr-notes');
  const error=el(body,'p','tr-error');
  error.setAttribute('role','alert');
  const footer=el(dialog,'footer','tr-footer');
  const summary=el(footer,'div','tr-summary');
  summary.setAttribute('role','status');
  const actions=el(footer,'div','tr-actions');
  const launch=button(actions,'tr-submit','开始试跑',start);
  const retry=button(actions,'tr-retry','刷新进度',poll);
  const pause=button(actions,'tr-pause','暂停',()=>act('pause'));
  pause.title='保留已完成的结果，恢复时会重做中断的步骤';
  const resume=button(actions,'tr-resume','恢复运行',()=>act('resume'));
  // Keep Cancel in place when Pause disappears between two clicks.
  const cancel=button(actions,'tr-cancel','取消试跑',()=>act('cancel'));
  cancel.title='结束试跑，可收取已完成的结果，无法继续';
  const receive=button(actions,'tr-collect','收取并打开',()=>act('collect'));
  const open=button(actions,'tr-open','打开项目',()=>act('open'));
  retry.hidden=cancel.hidden=pause.hidden=resume.hidden=receive.hidden=open.hidden=true;

  function updateModels(next){
    if(closed||run)return;
    models=next;
    if(busy)return;
    videos=available('video');
    const checking=models.some(m=>m.capability==='video'&&m.checking);
    const missing=checking?'正在检测视频模型':'需要视频模型';
    const film=choices.querySelector('[data-mode=film]');
    film.disabled=!videos.length;
    film.querySelector('small').textContent=videos.length?'2 张图 + 1 段视频':missing;
    selectedVideo=video.value||selectedVideo;
    setChoices(video,videos,selectedVideo,missing);
    configure();
  }
  function configure(){
    dialog.dataset.mode=mode;
    for(const b of choices.children)b.setAttribute('aria-pressed',String(mode===b.dataset.mode));
    video.parentElement.hidden=mode!=='film';
    variation.parentElement.hidden=mode==='text';
    summary.textContent=steps.slice(0,modes[mode]).join(' → ');
    launch.disabled=!images.length||mode==='film'&&!videos.length;
    notes.textContent=mode==='film'?'图生视频会用重绘后的图片作为首帧。':'';
    error.textContent=images.length?'':'没有可用的图片模型，请先在「模型与设备」检查本机模型和运行环境。';
  }
  function stop(){
    clearTimeout(timer);
    pending?.abort();
    pending=null;
  }
  function close(){
    if(closed)return;
    closed=true;
    stop();
    document.removeEventListener('visibilitychange',visibility);
    cards?.forEach(c=>c.release());
    dialog.close();
    dialog.remove();
    onClose?.();
  }
  function visibility(){
    if(document.hidden)clearTimeout(timer);
    else if(run&&!busy&&!pending)poll();
  }
  function sync(){
    // Panel refresh is independent of acknowledging this particular run.
    Promise.resolve().then(()=>refresh?.()).catch(()=>{});
  }
  function validate(data){
    if(!data||!/^[0-9a-f]{32}$/.test(data.id)||!/^[0-9a-f]{32}$/.test(data.project_id)||
       (run&&(data.id!==run.id||data.project_id!==run.project_id))||!Object.hasOwn(states,data.status)||
       !Array.isArray(data.steps)||data.steps.length!==modes[mode]||
       !data.steps.every(s=>s&&Object.hasOwn(states,s.status)&&(!s.results||Array.isArray(s.results))))
      throw Error('未能确认任务信息，请查看「后台任务」');
    return data;
  }
  async function start(){
    if(closed||busy||run||launch.disabled)return;
    const texts=mode==='text'?[prompt]:[prompt,variation];
    for(const text of texts){
      text.oninput();
      if(text.getAttribute('aria-invalid')==='true'){
        error.textContent='请为每个步骤填写 1 到 2000 个字符';
        text.focus();
        return;
      }
    }
    const number=seed.valueAsNumber;
    if(!Number.isInteger(number)||number<0||number>2147483647){
      error.textContent='起始种子需要 0 到 2147483647 之间的整数';
      seed.focus();
      return;
    }
    error.textContent='';
    form.disabled=launch.disabled=busy=true;
    launch.textContent='提交中…';
    try{
      const data=await submit({mode,seed:number,prompt:prompt.value.trim(),variation:variation.value.trim(),
        image:images.find(m=>m.id===image.value),video:mode==='film'?videos.find(m=>m.id===video.value):undefined});
      if(closed)return;
      run=validate(data);
      cards=run.steps.map((_,i)=>card(results,i));
      launch.hidden=form.hidden=true;
      results.hidden=false;
      body.scrollTop=0;
      busy=false;
      draw();
      poll();
    }catch(e){
      if(closed)return;
      form.disabled=busy=false;
      updateModels(models);
      error.textContent=e.message||'未能确认提交，请先查看「后台任务」';
      launch.textContent='开始试跑';
    }finally{sync();}
  }
  function draw(){
    dialog.dataset.status=run.status;
    run.steps.forEach((s,i)=>cards[i].update(s,run));
    const done=run.steps.filter(s=>s.status==='done').length;
    const wait=run.status==='running'&&describeJobProgress(run.steps.find(s=>
      s.status==='running'&&s.activity?.stage==='waiting_gpu'));
    summary.textContent=(run.collected?'已收取':wait?wait.label:states[run.status])+' · '+done+' / '+cards.length+' 步';
    const partial=!run.collected&&run.available>0&&finished(run)&&run.status!=='done';
    const paused=run.pause_reason==='manual'?'试跑已暂停。':'服务已重启。';
    notes.textContent=[run.error,wait&&[wait.title,wait.elapsed].filter(Boolean).join(' · '),
      run.status==='pausing'&&'正在停止当前步骤，已完成的结果会保留。',
      run.status==='paused'&&paused+'恢复时只重做未完成的步骤。取消试跑后无法继续。',
      run.status==='failed'&&partial&&'收取已有结果后将无法续跑。'].filter(Boolean).join(' ');
    pause.hidden=!['queued','running'].includes(run.status);
    cancel.hidden=!['queued','running','pausing','paused'].includes(run.status);
    resume.hidden=run.collected||!['paused','failed'].includes(run.status);
    receive.hidden=run.collected||!(run.available>0)||!finished(run);
    receive.textContent=partial?'收取已有结果并打开':'收取并打开';
    open.hidden=!run.collected&&!(finished(run)&&!run.available);
    retry.hidden=!error.textContent;
    for(const b of [cancel,pause,resume,receive,open,retry])b.disabled=busy;
  }
  async function poll(){
    if(closed||busy||pending||!run)return;
    clearTimeout(timer);
    const controller=pending=new AbortController();
    const timeout=setTimeout(()=>controller.abort(),12000);
    let failed=false;
    retry.disabled=true;
    try{
      const data=await request('runs/'+run.id,undefined,'GET',{signal:controller.signal});
      if(closed||pending!==controller)return;
      const next=validate(data);
      if(next.status!==run.status||next.collected!==run.collected)sync();
      run=next;
      error.textContent='';
    }catch{
      if(closed||pending!==controller)return;
      failed=true;
      error.textContent='暂时无法读取试跑进度，稍后会自动重试。也可在「后台任务」查看。';
    }finally{
      clearTimeout(timeout);
      if(!closed&&pending===controller){
        pending=null;
        draw();
        if(!document.hidden&&(failed||!finished(run)))
          timer=setTimeout(poll,failed||run.status==='paused'?5000:1300);
      }
    }
  }
  async function act(action){
    if(closed||busy||!run)return;
    busy=true;
    stop();
    error.textContent='';
    draw();
    try{
      if(['pause','resume','cancel'].includes(action)){
        const data=await request('runs/'+run.id+'/'+action,{});
        if(!closed)run=validate(data);
      }else{
        const ok=action==='collect'?await collect(run):await openProject(run.project_id);
        if(ok!==false)close();
      }
    }catch(e){error.textContent=e.message||'操作未确认，请刷新进度后重试';}
    finally{
      busy=false;
      sync();
      if(!closed){
        draw();
        if(!document.hidden&&(!finished(run)||action==='resume'&&error.textContent))timer=setTimeout(poll,1300);
      }
    }
  }
  updateModels(models);
  document.addEventListener('visibilitychange',visibility);
  dialog.showModal();
  return {close,updateModels};
}
