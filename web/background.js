import {request} from './workspace.js';
import {describeJobProgress} from './job-progress.js';

const labels={queued:'排队中',running:'运行中',pausing:'暂停中',paused:'已暂停',cancelling:'取消中',
  cancelled:'已取消',failed:'失败',done:'已完成',waiting:'等待中'};
const pausable=run=>['queued','running'].includes(run.status);
const active=run=>pausable(run)||['pausing','cancelling'].includes(run.status);
const claimable=run=>!run.collected && run.available>0 && ['done','failed','cancelled'].includes(run.status);
const resumable=run=>!run.collected && ['paused','failed'].includes(run.status);
const partial=run=>run.status==='failed'&&claimable(run);
const cancellable=run=>pausable(run)||['pausing','paused'].includes(run.status);
const pauseHelp='暂停会保留已完成的版本和视频段，恢复时会重做中断的图片或视频段。';

function pauseNote(run){
  if(run.status==='pausing')return '正在停止当前任务。暂停后可恢复运行，已完成的版本和视频段会保留。';
  if(run.status!=='paused')return '';
  const reason=run.pause_reason==='manual'?'手动暂停。':'服务已重启，任务已暂停。';
  return reason+'已保留完成的版本和视频段。恢复后将从未完成的部分继续。';
}

function recoveryNote(run,blocked){
  if(!resumable(run))return '';
  if(blocked)return '同一项目有其他任务正在运行。请等它结束或先暂停它，再恢复这项任务。';
  if(run.status==='paused')return '';
  const index=run.steps.findIndex(step=>step.status==='failed');
  const step=run.steps[index];
  const where=step?'第 '+(index+1)+' 步「'+(step.title||(step.video?'图生视频':'图片生成'))+'」失败。':'';
  const saved=run.available?'已保留 '+run.available+' 个版本。':'';
  return where+saved+'排除问题后可恢复运行，继续处理未完成的部分。';
}

function gpuWait(run){
  // Pausing and terminal jobs can briefly retain a stale activity snapshot.
  if(!pausable(run))return null;
  const step=run.steps.find(s=>s.activity?.stage==='waiting_gpu'&&['running','queued','waiting'].includes(s.status));
  const info=describeJobProgress(step);
  return info?.stage==='waiting_gpu'?{step,info}:null;
}

function add(parent,tag,cls,text){
  const el=document.createElement(tag);
  if(cls)el.className=cls;
  if(text!=null)el.textContent=text;
  parent.append(el);
  return el;
}

function action(parent,cls,text,fn){
  const button=add(parent,'button',cls,text);
  button.type='button';
  button.onclick=fn;
  return button;
}

function write(el,text){
  if(el.textContent!==text)el.textContent=text;
}

function cardFor(parent,id,invoke){
  const root=add(parent,'li','bg-run');
  root.dataset.id=id;
  const header=add(root,'div','bg-heading');
  const name=add(header,'h3');
  const here=add(header,'span','bg-here','当前项目');
  const status=add(header,'span','bg-status');
  status.setAttribute('role','status');
  const meta=add(root,'div','bg-meta');
  const date=add(meta,'span');
  const available=add(meta,'span','bg-available');
  const percent=add(meta,'span','bg-percent');
  const progress=add(root,'progress','bg-progress');
  const wait=add(root,'div','bg-wait');
  const reason=add(wait,'span','bg-wait-reason');
  reason.setAttribute('role','status');
  const elapsed=add(wait,'span','bg-wait-elapsed');
  const device=action(wait,'bg-device','模型与设备',()=>invoke(id,'device'));
  device.title='查看显卡状态或仅本次运行';
  const note=add(root,'p','bg-pause-note');
  const error=add(root,'p','bg-error');
  const recovery=add(root,'p','bg-recovery');
  const bottom=add(root,'div','bg-bottom');
  const details=add(bottom,'details','bg-details');
  const summary=add(details,'summary');
  const steps=add(details,'ol','bg-steps');
  const actions=add(bottom,'div','bg-actions');
  const project=action(actions,'bg-project','打开项目',()=>invoke(id,'project'));
  const cancel=action(actions,'bg-cancel','取消',()=>invoke(id,'cancel'));
  cancel.title=cancel.ariaDescription='取消后无法恢复运行，已生成的版本仍可收取';
  const pause=action(actions,'bg-pause','暂停',()=>invoke(id,'pause'));
  pause.title=pause.ariaDescription=pauseHelp;
  const resume=action(actions,'bg-resume','恢复运行',()=>invoke(id,'resume'));
  const collect=action(actions,'bg-collect','收取版本',()=>invoke(id,'collect'));
  const review=add(root,'div','bg-review');
  review.setAttribute('role','group');
  const warning=add(review,'p');
  warning.id='bg-warning-'+id;
  review.setAttribute('aria-labelledby',warning.id);
  const choices=add(review,'div','bg-actions');
  const confirm=action(choices,'bg-confirm','确认收取',()=>invoke(id,'confirm'));
  const back=action(choices,'bg-back','返回',()=>invoke(id,'back'));
  return {root,name,here,status,date,available,percent,progress,error,details,summary,steps,actions,
    project,cancel,pause,resume,collect,wait,reason,elapsed,device,note,recovery,review,warning,back,confirm};
}

function updateSteps(card,run,waiting){
  let units=0, completed=0, fraction=0;
  if(card.steps.childElementCount!==run.steps.length)card.steps.replaceChildren();
  run.steps.forEach((step,index)=>{
    let row=card.steps.children[index];
    if(!row){
      row=add(card.steps,'li','bg-step');
      add(row,'span','bg-number',String(index+1).padStart(2,'0'));
      add(row,'span','bg-step-title');
      add(row,'span','bg-step-state');
    }
    const count=step.count||1;
    const done=step.status==='done'?count:step.completed||0;
    const ratio=run.status==='paused'?done/count:Math.min(1,Math.max(done/count,step.progress||0));
    units+=count;
    completed+=done;
    fraction+=count*ratio;
    row.dataset.id=step.id;
    const state=run.status==='paused'&&['running','queued','waiting'].includes(step.status)?'paused':
      step.status==='running'&&['pausing','cancelling'].includes(run.status)?run.status:step.status;
    row.dataset.status=state;
    write(row.children[1],step.title||(step.video?'图生视频':'图片生成'));
    const blocked=waiting?.step===step;
    row.classList.toggle('bg-waiting',blocked);
    const parts=[step.video?done+'/'+count+' 段':'图片',blocked?waiting.info.label:labels[state]];
    if(state==='running'&&!blocked)parts.push(Math.floor(ratio*100)+'%');
    write(row.children[2],parts.join(' · '));
  });
  const ratio=run.status==='done'?1:fraction/Math.max(1,units);
  card.progress.value=ratio;
  card.progress.setAttribute('aria-label',run.title+' 总进度');
  write(card.percent,Math.floor(ratio*100)+'%');
  write(card.summary,run.steps.length+' 个步骤 · '+completed+'/'+units+' 个任务');
}

export function createBackground({button,notify,collect,openProject,current,openDevice}){
  const badge=add(button,'span','bg-badge');
  badge.setAttribute('aria-hidden','true');
  badge.hidden=true;
  button.setAttribute('aria-haspopup','dialog');
  button.setAttribute('aria-expanded','false');
  button.onclick=open;
  let runs=[], view, timer, pending, busy, loaded=false, offline=false, message='';

  function conflict(run){
    return runs.some(other=>other.id!==run.id && other.project_id===run.project_id && active(other));
  }

  function draw(){
    const running=runs.filter(active).length;
    const waits=runs.map(gpuWait);
    const waiting=waits.filter(Boolean).length;
    // Count partial failures once, under recovery. Collecting ends the run.
    const ready=runs.filter(r=>claimable(r)&&!resumable(r)).length;
    const attention=runs.filter(resumable).length;
    const count=running+ready+attention;
    const stats=[(running-waiting)+' 项进行中',ready+' 项待收取'];
    if(waiting)stats.splice(1,0,waiting+' 项等待显卡');
    if(attention)stats.push(attention+' 项可恢复');
    const label=stats.join(' · ');
    badge.hidden=!count;
    write(badge,count>99?'99+':String(count));
    button.title=count?'后台任务 · '+label:'后台任务';
    button.setAttribute('aria-label',button.title);
    if(!view)return;
    const {list,cards,summary,empty,warning}=view;
    write(summary,loaded?label:offline?'暂时无法同步':'正在读取后台任务…');
    empty.hidden=!loaded || !!runs.length || offline;
    const alert=message || (offline?'暂时无法连接本机服务，稍后会自动重试。':'');
    warning.hidden=!alert;
    write(warning,alert);
    const project=current();
    const present=new Set(runs.map(r=>r.id));
    for(const [id,card] of cards)if(!present.has(id)){
      card.root.remove();
      cards.delete(id);
    }
    // Retain focus, disclosure state and scroll position across polling ticks.
    runs.forEach((run,index)=>{
      let card=cards.get(run.id);
      if(!card){
        card=cardFor(list,run.id,invoke);
        cards.set(run.id,card);
        card.details.open=index===0 && active(run);
      }
      if(list.children[index]!==card.root)list.insertBefore(card.root,list.children[index]||null);
      card.root.dataset.status=run.status;
      write(card.name,run.title||'未命名项目');
      card.name.title=card.name.textContent;
      card.here.hidden=run.project_id!==project;
      const info=waits[index]?.info;
      card.root.classList.toggle('bg-waiting',!!info);
      write(card.status,info?.label??labels[run.status]);
      card.wait.hidden=!info;
      write(card.reason,info?.hint??'');
      card.reason.title=info?.title??'';
      write(card.elapsed,info?.elapsed??'');
      card.device.hidden=!info||typeof openDevice!=='function';
      card.device.disabled=!!busy;
      write(card.date,new Date(run.created_at*1000).toLocaleString('zh-CN',{hour12:false}));
      const amount=run.available+' 个版本';
      const readyToCollect=claimable(run)&&!resumable(run);
      write(card.available,run.collected?'已收取 '+amount:readyToCollect?amount+' 待收取':'已生成 '+amount);
      card.available.classList.toggle('bg-ready',readyToCollect);
      const note=pauseNote(run);
      card.note.hidden=!note;
      write(card.note,note);
      card.error.hidden=!run.error;
      write(card.error,run.error||'');
      const blocked=conflict(run);
      const guidance=recoveryNote(run,blocked);
      card.recovery.hidden=!guidance;
      write(card.recovery,guidance);
      if(card.pendingCount!=null&&(offline||!partial(run)||card.pendingCount!==run.available))card.pendingCount=null;
      const reviewing=card.pendingCount!=null;
      card.review.hidden=!reviewing;
      card.actions.hidden=reviewing;
      card.confirm.disabled=card.back.disabled=!!busy;
      if(reviewing)write(card.warning,'只收取已完成的 '+run.available+' 个版本？收取后这项任务将无法恢复运行。');
      write(card.collect,partial(run)?'仅收取现有版本':'收取版本');
      card.resume.title=card.resume.ariaDescription=blocked?'该项目已有后台任务运行中':'从未完成的图片或视频段继续';
      card.collect.title=run.status==='failed'?'收取已完成的版本后，此任务将无法恢复运行':'将已完成的版本加入所属项目';
      // Keep Cancel at the right edge when Pause disappears mid-request.
      const show={project:card.here.hidden,pause:pausable(run),collect:claimable(run),
        resume:resumable(run),cancel:cancellable(run)};
      let position=0;
      for(const [key,visible] of Object.entries(show)){
        const button=card[key];
        if(!visible){button.remove();continue;}
        const next=card.actions.children[position++];
        if(next!==button)card.actions.insertBefore(button,next||null);
        button.disabled=!!busy || key!=='project' && (offline || key==='resume' && blocked);
      }
      updateSteps(card,run,waits[index]);
    });
  }

  function schedule(){
    clearTimeout(timer);
    if(document.hidden || !button.isConnected)return;
    const delay=offline?(view?6000:30000):runs.some(active)?(view?1500:4500):(view?5000:30000);
    timer=setTimeout(refresh,delay);
  }

  function invalidate(){
    clearTimeout(timer);
    pending?.controller.abort();
    pending=null;
  }

  function refresh(){
    if(pending)return pending.promise;
    clearTimeout(timer);
    const controller=new AbortController();
    const deadline=setTimeout(()=>controller.abort(),12000);
    const read=pending={controller};
    read.promise=request('runs',undefined,'GET',{signal:controller.signal}).then(data=>{
      if(read!==pending)return;
      if(!Array.isArray(data?.runs) || data.runs.some(r=>!r?.id || !Array.isArray(r.steps) ||
          r.steps.some(step=>!step || typeof step!=='object')))throw Error();
      runs=data.runs;
      loaded=true;
      offline=false;
    }).catch(()=>{
      if(read===pending)offline=true;
    }).finally(()=>{
      clearTimeout(deadline);
      if(read===pending){
        pending=null;
        draw();
        schedule();
      }
    }).then(()=>runs);
    return read.promise;
  }

  async function invoke(id,key){
    const run=runs.find(r=>r.id===id);
    if(!run || busy || offline&&['pause','resume','cancel','collect'].includes(key))return;
    if(key==='device'){
      if(!gpuWait(run)||typeof openDevice!=='function')return;
      close();
      try{await openDevice();}
      catch(error){notify(error?.message||'无法打开模型与设备');}
      return;
    }
    if(key==='pause' && !pausable(run) || key==='collect' && !claimable(run) || key==='cancel' && !cancellable(run) ||
       key==='resume' && (!resumable(run)||conflict(run)))return;
    const owner=view, card=owner?.cards.get(id);
    if(key==='collect'&&partial(run)){
      card.pendingCount=run.available;
      draw();
      card.back.focus();
      return;
    }
    if(key==='back'||key==='confirm'){
      if(!card||!partial(run)||offline||card.pendingCount!==run.available)return;
      card.pendingCount=null;
      draw();
      card.collect.focus();
      if(key==='back')return;
      key='collect';
    }
    const refocus=card&&document.activeElement===card[key]&&['pause','resume'].includes(key);
    busy=id;
    message='';
    draw();
    try{
      if(key==='project'){
        close();
        await openProject(run.project_id);
      }else if(key==='collect')await collect(run);
      else await request('runs/'+encodeURIComponent(id)+'/'+key,{});
    }catch(error){
      message=error?.message||'操作未确认，请检查任务状态。';
      if(!view)notify(message);
    }finally{
      invalidate();
      await refresh();
      busy=null;
      draw();
      if(refocus&&owner===view&&card.root.isConnected&&
         [document.body,view.dialog,card[key]].includes(document.activeElement)){
        const target=[card.pause,card.resume].find(b=>b.isConnected&&!b.disabled);
        (target||card.summary).focus({preventScroll:true});
      }
    }
  }

  function close(){
    if(!view)return;
    const {dialog,previous}=view;
    view=null;
    if(dialog.open)dialog.close();
    dialog.remove();
    button.setAttribute('aria-expanded','false');
    if(previous?.isConnected)previous.focus({preventScroll:true});
    schedule();
  }

  function open(){
    if(view)return refresh();
    const previous=document.activeElement;
    const dialog=add(document.body,'dialog');
    dialog.id='backgroundRuns';
    dialog.setAttribute('aria-labelledby','bg-title');
    dialog.setAttribute('aria-describedby','bg-help');
    const header=add(dialog,'header','bg-header');
    const heading=add(header,'div');
    add(heading,'h2',null,'后台任务').id='bg-title';
    const summary=add(heading,'p','bg-stats');
    summary.setAttribute('role','status');
    action(header,'bg-refresh','刷新',()=>{message='';refresh();});
    const dismiss=action(header,'bg-close','×',close);
    dismiss.setAttribute('aria-label','关闭后台任务');
    dismiss.autofocus=true;
    const warning=add(dialog,'p','bg-warning');
    warning.setAttribute('role','alert');
    const body=add(dialog,'div','bg-body');
    const empty=add(body,'p','bg-empty','还没有后台任务。选中生成器后，选择「运行选区」中的「后台运行」。');
    const list=add(body,'ol','bg-list');
    list.setAttribute('aria-label','所有项目的后台任务');
    const help=add(dialog,'footer','bg-help');
    help.id='bg-help';
    add(help,'p',null,pauseHelp+'取消后不能恢复。');
    add(help,'p',null,'关闭页面后请保留本机服务。完成的版本可以收取到原项目。');
    dialog.onkeydown=event=>event.stopPropagation();
    dialog.oncancel=event=>{
      event.preventDefault();
      const review=document.activeElement?.closest('.bg-review');
      if(review)review.querySelector('.bg-back').click();
      else close();
    };
    dialog.onclose=()=>{if(view?.dialog===dialog)close();};
    view={dialog,previous,summary,warning,empty,list,cards:new Map()};
    message='';
    button.setAttribute('aria-expanded','true');
    draw();
    dialog.showModal();
    return refresh();
  }

  function submitted(run){
    invalidate();
    runs=[run,...runs.filter(r=>r.id!==run.id)];
    loaded=true;
    offline=false;
    message='';
    draw();
    schedule();
    notify('已加入后台任务，完成后可收取版本');
  }

  document.addEventListener('visibilitychange',()=>{
    if(document.hidden)clearTimeout(timer);
    else refresh();
  });
  refresh();
  return {refresh,open,submitted};
}
