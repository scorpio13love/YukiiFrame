// Selection order is local to the dialog. The planner owns dependency order.
let active;

function add(parent,tag,cls,text){
  const element=document.createElement(tag);
  if(cls)element.className=cls;
  if(text!=null)element.textContent=text;
  parent.append(element);
  return element;
}

function button(parent,cls,text,action,label){
  const el=add(parent,'button',cls,text);
  el.type='button';
  el.onclick=action;
  if(label){
    el.setAttribute('aria-label',label);
    el.title=label;
  }
  return el;
}

function thumbnail(parent,url){
  if(!url)return;
  let src;
  try{src=new URL(url,document.baseURI);}catch{return;}
  if(src.origin!==location.origin && !src.href.startsWith('data:image/'))return;
  const image=add(parent,'img','rp-thumbnail');
  image.alt='';
  image.loading='lazy';
  image.decoding='async';
  image.draggable=false;
  image.onerror=()=>image.remove();
  image.src=src.href;
}

export function openRunPlan({targets,describe,plan,start,background,locate}){
  active?.close();
  const previous=document.activeElement;
  const dialog=add(document.body,'dialog');
  dialog.id='runPlan';
  dialog.setAttribute('aria-labelledby','rp-title');
  dialog.setAttribute('aria-describedby','rp-help rp-summary');
  const header=add(dialog,'header','rp-header');
  const heading=add(header,'div');
  add(heading,'h2',null,'运行选区').id='rp-title';
  add(heading,'p',null,'上游优先，共用节点只运行一次。').id='rp-help';
  const dismiss=button(header,'rp-dismiss','×',close,'关闭运行预检');
  dismiss.autofocus=true;

  const body=add(dialog,'div','rp-body');
  const left=add(body,'section','rp-selection');
  const leftHeader=add(left,'h3',null,'目标顺序');
  add(leftHeader,'span','rp-count',targets.length);
  const list=add(left,'ol','rp-targets');
  list.setAttribute('aria-label','所选生成器，按优先顺序排列');
  const right=add(body,'section','rp-execution');
  const rightHeader=add(right,'h3',null,'执行顺序');
  const count=add(rightHeader,'span','rp-count');
  const scroll=add(right,'div','rp-results');
  const problems=add(scroll,'div','rp-problems');
  problems.setAttribute('role','alert');
  const steps=add(scroll,'ol','rp-steps');
  steps.setAttribute('aria-label','生成器执行与复用顺序');
  const empty=add(scroll,'p','rp-empty');

  const footer=add(dialog,'footer','rp-footer');
  const info=add(footer,'div','rp-info');
  const label=add(info,'label','rp-force-label');
  const force=add(label,'input','rp-force');
  force.type='checkbox';
  force.checked=false;
  force.disabled=!targets.length;
  label.append('强制重跑所选生成器');
  const summary=add(info,'p','rp-summary');
  summary.id='rp-summary';
  summary.setAttribute('role','status');
  const announcement=add(info,'span','rp-announcement');
  announcement.setAttribute('role','status');
  const actions=add(footer,'div','rp-actions');
  button(actions,'rp-cancel','取消',close);
  function begin(callback){
    // Keep the preview intact for the caller's final stale-plan check.
    if(closed || submit.disabled)return;
    const ids=order(), rerun=force.checked;
    close();
    callback(ids,rerun);
  }
  let enqueue;
  if(background){
    add(info,'p','rp-hint','后台按本次设置运行。保留本机服务，关闭页面后仍会继续，完成后到「后台任务」收取版本。').id='rp-hint';
    enqueue=button(actions,'rp-background','后台运行',()=>begin(background));
    enqueue.setAttribute('aria-describedby','rp-hint');
  }
  const submit=button(actions,'rp-start','开始运行',()=>begin(start));

  const handle={close};
  let closed=false;
  function close(){
    if(closed)return;
    closed=true;
    active=null;
    handle.close=()=>{};
    if(dialog.open)dialog.close();
    dialog.remove();
    if(previous?.isConnected)previous.focus({preventScroll:true});
  }
  dialog.oncancel=event=>{event.preventDefault();close();};
  dialog.onclose=close;
  dialog.onkeydown=event=>event.stopPropagation();

  function details(id){
    try{return describe(id)||{};}
    catch{return {};}
  }
  function locateButton(parent,id,title){
    if(!id || !locate)return;
    button(parent,'rp-locate','定位',()=>{
      if(closed)return;
      close();
      locate(id);
    },'定位到'+title);
  }
  const selection=targets.map((id,index)=>{
    const data=details(id);
    const title=data.title||'生成器 '+(index+1);
    const item=add(list,'li','rp-target');
    item.dataset.id=id;
    const number=add(item,'span','rp-index');
    thumbnail(item,data.thumbnail);
    const text=add(item,'div','rp-description');
    add(text,'strong',null,title).title=title;
    if(data.detail)add(text,'small',null,data.detail).title=data.detail;
    const buttons=add(item,'div','rp-sort');
    const target={id,item,title,number};
    target.up=button(buttons,'rp-up','↑',()=>move(target,-1),'上移 '+title);
    target.down=button(buttons,'rp-down','↓',()=>move(target,1),'下移 '+title);
    return target;
  });
  if(!selection.length)add(left,'p','rp-empty','请先在画布上选择生成器');
  const order=()=>selection.map(item=>item.id);

  function numberTargets(){
    selection.forEach(({number,up,down},index)=>{
      number.textContent=String(index+1).padStart(2,'0');
      up.disabled=index===0;
      down.disabled=index===selection.length-1;
    });
  }
  function move(target,delta){
    const current=selection.indexOf(target), next=current+delta;
    const neighbor=selection[next];
    if(!neighbor)return;
    selection[current]=neighbor;
    selection[next]=target;
    if(delta<0)neighbor.item.before(target.item);
    else neighbor.item.after(target.item);
    numberTargets();
    refresh();
    const control=delta<0?target.up:target.down;
    const alternate=delta<0?target.down:target.up;
    (control.disabled?alternate:control).focus({preventScroll:true});
    target.item.scrollIntoView({block:'nearest'});
    announcement.textContent=target.title+' 已移到第 '+(next+1)+' 位';
  }

  function refresh(){
    submit.disabled=true;
    if(enqueue)enqueue.disabled=true;
    let rows=[], errors=[];
    try{
      if(selection.length){
        const result=plan(order(),force.checked);
        if(!Array.isArray(result?.rows) || !Array.isArray(result.errors))throw Error('无法读取运行计划');
        rows=result.rows;
        errors=result.errors;
      }
    }catch(error){
      errors=[{id:error?.id||error?.nodeId,message:error?.message||String(error||'运行预检失败')}];
    }
    problems.replaceChildren();
    problems.hidden=!errors.length;
    for(const error of errors){
      const item=add(problems,'div','rp-error');
      const text=add(item,'div');
      const title=error.id && details(error.id).title;
      if(title)add(text,'strong',null,title);
      add(text,'p',null,error.message||'请检查生成器设置');
      if(error.id)item.dataset.id=error.id;
      locateButton(item,error.id,title||'问题节点');
    }
    steps.replaceChildren();
    let runs=0, jobs=0, segments=0;
    for(const row of rows){
      const item=add(steps,'li','rp-step');
      item.dataset.id=row.id;
      item.dataset.run=String(row.run);
      item.dataset.target=String(row.target);
      const units=Number.isInteger(row.units)&&row.units>0?row.units:1;
      const segmentCount=row.segmentCount||units;
      if(row.run){
        runs++;
        jobs+=units;
        if(row.video)segments+=segmentCount;
      }
      add(item,'span','rp-status',row.run?'运行':'复用');
      const text=add(item,'div','rp-description');
      const title=details(row.id).title||'生成器';
      add(text,'strong',null,title).title=title;
      const kind=row.video?'视频'+(row.run?' '+segmentCount+' 段':''):'图片';
      add(text,'small',null,[row.target?'目标':'上游',kind,row.reason].filter(Boolean).join(' · '));
      locateButton(item,row.id,title);
    }
    scroll.scrollTop=0;
    count.textContent=rows.length;
    empty.hidden=!!(errors.length||rows.length);
    if(!empty.hidden)empty.textContent='暂无执行步骤';
    const totals=['运行 '+runs+' 个生成器',jobs+' 个任务'];
    if(segments)totals.push('含 '+segments+' 段视频');
    if(rows.length>runs)totals.push('复用 '+(rows.length-runs)+' 个');
    summary.classList.toggle('rp-blocked',!!errors.length);
    if(errors.length)summary.textContent='请先处理 '+errors.length+' 个问题'+(rows.length?' · '+totals.slice(1).join(' · '):'');
    else if(!rows.length)summary.textContent='没有可运行的任务';
    else if(!runs)summary.textContent='全部 '+rows.length+' 个生成器均可复用，无需运行';
    else summary.textContent=totals.join(' · ');
    submit.disabled=!!errors.length || !selection.length || !runs;
    if(enqueue)enqueue.disabled=submit.disabled;
  }
  force.onchange=refresh;
  numberTargets();
  refresh();
  dialog.showModal();
  active=handle;
  return handle;
}
