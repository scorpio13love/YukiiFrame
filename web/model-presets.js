import {videoSize} from './graph.js';

// Explicitly project both saved and restored data. Never serialize the node,
// its inputs, prompts, model paths, seed or generated versions.
function parameters(source,mode,model){
  const {steps}=source;
  if(!Number.isInteger(steps)||steps<1||steps>(mode==='h3'?40:50))return;
  if(mode==='image'){
    const {size,strength}=source;
    if(!['512x512','768x512','512x768','768x768'].includes(size))return;
    if(model.kind==='P-H3')return steps===8?{size,steps}:undefined;
    if(!Number.isFinite(strength)||strength<.1||strength>1)return;
    return {size,steps,strength};
  }
  const {segments=1,video_size=mode==='h3'?'384x224':'1024x576'}=source;
  if(!Number.isInteger(segments)||segments<1||segments>4)return;
  try{videoSize({h3:mode==='h3',video_size});}catch{return;}
  if(mode==='h3'){
    const {frames=22,turbo=false}=source;
    if(![5,22,39,56].includes(frames)||typeof turbo!=='boolean'||(turbo&&steps!==8))return;
    return {steps,segments,video_size,frames,turbo,fps:24};
  }
  const {fps=7,motion_bucket_id=127,noise_aug_strength=.02}=source;
  if(!Number.isInteger(fps)||fps<4||fps>14||!Number.isInteger(motion_bucket_id)||
      motion_bucket_id<1||motion_bucket_id>255||!Number.isFinite(noise_aug_strength)||
      noise_aug_strength<0||noise_aug_strength>1)return;
  return {steps,segments,video_size,fps,motion_bucket_id,noise_aug_strength};
}

function summary(p){
  const values=[(p.size||p.video_size).replace('x',' × '),p.steps+' 步'];
  if(p.strength)values.push('重绘 '+p.strength);
  if(p.video_size)values.push(p.fps+' fps',p.segments+' 段');
  if(p.frames)values.push(p.frames+' 帧 / 段');
  if(p.turbo)values.push('Turbo');
  if(p.motion_bucket_id)values.push('运动 '+p.motion_bucket_id,'扰动 '+p.noise_aug_strength);
  return values.join(' · ');
}

function element(parent,tag,text,cls){
  const child=document.createElement(tag);
  if(text)child.textContent=text;
  if(cls)child.className=cls;
  parent.append(child);
  return child;
}
function button(parent,text,fn,cls){
  const b=element(parent,'button',text,cls);
  b.type='button';
  b.onclick=fn;
  return b;
}

export async function openPresets(node,model,apply,compatibleCount=1){
  const mode=node.video?(node.h3?'h3':'svd'):'image';
  const current=parameters(node,mode,model);
  const binding=new TextEncoder().encode(JSON.stringify([mode,model.kind,model.id]));
  const hash=await crypto.subtle.digest('SHA-256',binding);
  const key='yukiiframe.presets.v1.'+Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,'0')).join('');
  if(document.querySelector('dialog[open]'))return;
  let raw=localStorage.getItem(key);
  let items=[];
  try{
    const data=JSON.parse(raw);
    if(Array.isArray(data))for(const row of data.slice(0,30)){
      if(typeof row?.name!=='string'||!row.name.trim()||row.name.length>32||!row.params)continue;
      const params=parameters(row.params,mode,model);
      if(params)items.push({name:row.name,params});
    }
  }catch{/* Invalid browser data is never passed to the node. */}
  const panel=element(document.body,'dialog');
  panel.id='modelPresets';
  panel.setAttribute('aria-label','参数预设');
  const head=element(panel,'div','','mp-head');
  element(head,'strong','参数预设');
  element(head,'span',model.name);
  button(head,'关闭',()=>panel.close());
  const info=element(panel,'div','','mp-current');
  element(info,'b','当前参数');
  element(info,'p',current?summary(current):'当前参数超出范围，请先检查节点');
  const form=element(info,'form');
  const input=element(form,'input');
  input.placeholder='预设名称';
  input.setAttribute('aria-label',input.placeholder);
  input.maxLength=32;
  input.autofocus=true;
  const save=element(form,'button','保存当前','mp-primary');
  save.disabled=!current;
  const cancel=button(form,'取消',()=>reset());
  cancel.hidden=true;
  const status=element(panel,'div','','mp-status');
  status.setAttribute('role','status');
  let batch;
  if(compatibleCount>1){
    const label=element(panel,'label','','mp-batch');
    batch=element(label,'input');
    batch.type='checkbox';
    label.append('应用到选中的 '+compatibleCount+' 个同模型节点');
  }
  const list=element(panel,'div','','mp-list');
  element(panel,'small','仅保存在此浏览器，按模型区分。应用时保留提示词、种子、素材和取景。');
  let editing=null;
  function reset(){
    editing=null;
    input.value='';
    cancel.hidden=true;
    save.textContent='保存当前';
    save.disabled=!current;
    status.textContent='';
  }
  function write(next){
    try{
      if(raw!==localStorage.getItem(key)){
        status.textContent='预设已在其他窗口修改，请重新打开';
        return;
      }
      const json=next.length?JSON.stringify(next):null;
      if(json)localStorage.setItem(key,json);
      else localStorage.removeItem(key);
      raw=json;
      items=next;
      reset();
      render();
    }catch{status.textContent='保存失败，请检查浏览器存储权限和空间';}
  }
  form.onsubmit=e=>{
    e.preventDefault();
    const name=input.value.trim();
    if(!name)return status.textContent='请填写预设名称';
    if(items.some(row=>row!==editing&&row.name===name))return status.textContent='名称已存在，请换一个名称';
    if(editing)write(items.map(row=>row===editing?{...row,name}:row));
    else if(items.length>=30)status.textContent='每个模型最多保存 30 个预设';
    else if(current)write([{name,params:current},...items]);
  };
  function render(){
    list.replaceChildren();
    if(!items.length)element(list,'p','此模型还没有预设。输入名称，保存当前参数。','mp-empty');
    for(const row of items){
      const item=element(list,'div','','mp-item');
      const detail=element(item,'div');
      element(detail,'strong',row.name);
      element(detail,'p',summary(row.params));
      button(item,'改名',()=>{
        editing=row;
        input.value=row.name;
        input.select();
        cancel.hidden=false;
        save.textContent='保存名称';
        save.disabled=false;
        status.textContent='';
      });
      const remove=button(item,'移除',()=>{
        if(remove.textContent==='确认移除')write(items.filter(other=>other!==row));
        else remove.textContent='确认移除';
      });
      remove.onblur=()=>{remove.textContent='移除';};
      const unavailable=row.params.turbo&&!model.turbo_available;
      button(item,unavailable?'缺 Turbo':'应用',()=>{
        if(apply(row.params,batch?.checked))panel.close();
        else status.textContent='模型或节点状态已变化，请待任务结束后重新打开';
      },'mp-apply').disabled=unavailable;
    }
  }
  panel.onclose=()=>panel.remove();
  render();
  panel.showModal();
}
