import {videoOptions,videoSize} from './graph.js';

const axes={
  motion_bucket_id:{label:'运动强度',min:1,max:255,spacing:60,
    hint:'数值越大，画面中的运动通常越明显。'},
  noise_aug_strength:{label:'首帧扰动',min:0,max:1,spacing:.02,
    hint:'数值越高，画面越容易偏离首帧。'},
  seed:{label:'随机种子',min:0,max:2147483647,
    hint:'保持相同的运动设置，试试不同的动作和细节。'}
};
const imagePath=/^\/(?:api\/assets\/[a-f0-9]{64}|outputs\/[a-f0-9]{32}(?:\.input)?\.png)$/;

function checkCount(count){
  if(!Number.isInteger(count)||count<2||count>4)throw Error('每次可试拍 2 到 4 条视频');
}
function checkAxis(axis){
  if(typeof axis!=='string'||!Object.hasOwn(axes,axis))throw Error('请只选择一项试拍参数');
  return axes[axis];
}
function checkValue(axis,value){
  const {label,min,max}=checkAxis(axis);
  const integer=axis!=='noise_aug_strength';
  if(!Number.isFinite(value)||value<min||value>max||(integer&&!Number.isInteger(value)))
    throw Error(label+'须为 '+min+' 到 '+max+' 之间的'+(integer?'整数':'数值'));
}

// Only copy motion controls. A legacy take may have no live source image.
export function motionControls(params){
  const {seed,steps}=params||{};
  const {fps,motion_bucket_id,noise_aug_strength}=videoOptions(params||{});
  const controls={seed,steps,fps,motion_bucket_id,noise_aug_strength};
  for(const key of Object.keys(axes))checkValue(key,controls[key]);
  if(!Number.isInteger(fps)||fps<4||fps>14)throw Error('帧率须为 4 到 14 之间的整数');
  if(!Number.isInteger(steps)||steps<1||steps>50)throw Error('推理步数须为 1 到 50 之间的整数');
  return controls;
}

export function motionSettings(params){
  if(typeof params?.url!=='string'||!imagePath.test(params.url))throw Error('请连接一张本机首帧图片');
  const options=videoOptions(params);
  // A take is always one segment, even on a generator set up for continuation.
  delete options.segments;
  return {...options,...motionControls(params),url:params.url};
}

export function motionRequest(axis,values){
  checkAxis(axis);
  checkCount(Array.isArray(values)?values.length:0);
  for(const v of values)checkValue(axis,v);
  if(new Set(values).size!==values.length)throw Error('试拍参数不能重复，请给每条视频填写不同的值');
  return {axis,values:[...values]};
}

export function suggestMotionValues(params,axis='motion_bucket_id',count=3){
  checkCount(count);
  const {min,max,spacing}=checkAxis(axis);
  const current=axis==='seed'?params.seed:videoOptions(params)[axis];
  checkValue(axis,current);
  if(axis==='seed')return Array.from({length:count},(_,i)=>(current+i)%(max+1));
  // Preserve the exact generator value, then try its nearest neighbours.
  // Near an endpoint, extend towards the other end instead of clamping.
  const values=[current];
  for(let i=1;i<count&&values.length<count;i++){
    for(const sign of [1,-1]){
      const value=Number((current+sign*i*spacing).toFixed(8));
      if(value>=min&&value<=max)values.push(value);
      if(values.length===count)break;
    }
  }
  return values.sort((a,b)=>a-b);
}

function el(parent,tag,cls,text){
  const node=document.createElement(tag);
  node.className=cls;
  if(text!=null)node.textContent=text;
  parent.append(node);
  return node;
}
function button(parent,cls,text,action){
  const node=el(parent,'button',cls,text);
  node.type='button';
  node.onclick=action;
  return node;
}

export function openMotionTakes({params,submit,onClose}){
  const settings=motionSettings(params);
  const [width,height]=videoSize(settings);
  const contain=settings.image_fit==='contain';
  let axis='motion_bucket_id',count=3,busy=false,closed=false,ready=false;
  const edits=new Map();
  const dialog=el(document.body,'dialog','motion-takes');
  dialog.setAttribute('aria-label','运动试拍');
  dialog.onkeydown=e=>e.stopPropagation();
  dialog.oncancel=e=>{e.preventDefault();if(!busy)close();};
  dialog.onclose=close;
  const header=el(dialog,'header','mt-header');
  el(header,'h2','mt-title','运动试拍');
  el(header,'span','mt-subtitle','固定首帧，只改一项参数');
  const cross=button(header,'mt-close','×',close);
  cross.ariaLabel='关闭运动试拍';
  const body=el(dialog,'div','mt-body');
  const side=el(body,'section','mt-preview');
  const heading=el(side,'div','mt-heading');
  el(heading,'strong','mt-label','共用首帧');
  el(heading,'span','mt-fit',contain?'完整画面':settings.image_crop?'自定取景':'居中裁剪');
  const stage=el(side,'div','mt-stage');
  const frame=el(stage,'div','mt-frame svd-frame'+(contain?' svd-contain':''));
  frame.style.aspectRatio=width+' / '+height;
  frame.style.setProperty('--mt-ratio',width/height);
  if(contain){
    const blur=el(frame,'img','svd-back');
    blur.alt='';
    blur.src=settings.url;
  }
  const image=el(frame,'img','mt-source');
  image.alt='试拍首帧取景';
  if(settings.image_crop)globalThis.YukiiCamera.apply(image,settings.image_crop);
  const spec=el(side,'dl','mt-spec');
  for(const [key,value] of [['画幅',width+' × '+height],['帧率',settings.fps+' fps'],
    ['推理步数',settings.steps+' 步'],['每条时长',Number((14/settings.fps).toFixed(2))+' 秒']]){
    const pair=el(spec,'div','mt-pair');
    el(pair,'dt','mt-key',key);
    el(pair,'dd','mt-data',value);
  }

  const controls=el(body,'fieldset','mt-controls');
  const bar=el(controls,'div','mt-heading');
  el(bar,'strong','mt-label','比较参数');
  const current=el(bar,'span','mt-current');
  const tabs=el(controls,'div','mt-tabs');
  tabs.setAttribute('role','group');
  tabs.ariaLabel='比较参数';
  for(const [key,{label}] of Object.entries(axes)){
    const tab=button(tabs,'mt-axis',label,()=>{axis=key;draw();});
    tab.dataset.axis=key;
  }
  const hint=el(controls,'p','mt-hint');
  const options=el(controls,'div','mt-options');
  el(options,'strong','mt-label','试拍条数');
  const counts=el(options,'div','mt-counts');
  counts.setAttribute('role','group');
  counts.ariaLabel='试拍条数';
  for(const n of [2,3,4]){
    button(counts,'mt-count',n,()=>{count=n;draw();}).dataset.count=n;
  }
  button(options,'mt-reset','回填建议',()=>{edits.delete(axis);draw();});
  const rows=el(controls,'div','mt-rows');
  const fixed=el(controls,'p','mt-fixed');
  const footer=el(dialog,'footer','mt-footer');
  const error=el(footer,'p','mt-error');
  error.setAttribute('role','alert');
  const summary=el(footer,'p','mt-summary');
  const actions=el(footer,'div','mt-actions');
  const cancel=button(actions,'mt-cancel','取消',close);
  const launch=button(actions,'mt-submit','',send);

  function draw(){
    for(const tab of tabs.children)tab.setAttribute('aria-pressed',String(tab.dataset.axis===axis));
    for(const tab of counts.children)tab.setAttribute('aria-pressed',String(+tab.dataset.count===count));
    const {label,min,max,hint:help}=axes[axis];
    current.textContent='当前值 '+settings[axis];
    hint.textContent=help+'范围 '+min+' – '+max+(axis==='noise_aug_strength'?'':'，仅限整数');
    fixed.textContent='固定 '+Object.keys(axes).filter(key=>key!==axis)
      .map(key=>axes[key].label+' '+settings[key]).join(' · ');
    summary.textContent='每条独立生成 14 帧，不会续拍。总耗时约为单段的 '+count+' 倍。';
    launch.textContent='开始试拍 · '+count+' 条';
    const values=edits.get(axis)??[];
    for(const v of suggestMotionValues(settings,axis,count)){
      if(values.length>=count)break;
      if(!values.some(s=>Number(s)===v))values.push(String(v));
    }
    rows.replaceChildren();
    error.textContent='';
    values.slice(0,count).forEach((value,i)=>{
      const line=el(rows,'div','mt-row');
      const letter='ABCD'[i];
      el(line,'span','mt-letter',letter);
      const slider=axis==='seed'?null:el(line,'input','mt-slider');
      const number=el(line,'input','mt-value');
      Object.assign(number,{type:'number',value,min,max,step:axis==='noise_aug_strength'?'any':1,
        ariaLabel:letter+' 档'+label});
      number.oninput=()=>{
        values[i]=number.value;
        edits.set(axis,values);
        if(slider&&Number.isFinite(number.valueAsNumber))slider.value=number.value;
        error.textContent='';
      };
      if(slider){
        Object.assign(slider,{type:'range',min,max,step:axis==='noise_aug_strength' ? .01 : 1,value,
          ariaLabel:letter+' 档'+label+'滑块'});
        slider.oninput=()=>{number.value=slider.value;number.oninput();};
      }
      number.onkeydown=e=>{
        if(e.key==='Enter'&&!e.isComposing){e.preventDefault();send();}
      };
    });
  }

  async function send(){
    if(busy||closed||!ready)return;
    error.textContent='';
    try{
      const data=motionRequest(axis,Array.from(rows.querySelectorAll('.mt-value'),n=>n.valueAsNumber));
      busy=controls.disabled=cross.disabled=cancel.disabled=launch.disabled=true;
      launch.textContent='提交中…';
      await submit(data);
      close();
    }catch(e){
      if(closed)return;
      busy=controls.disabled=cross.disabled=cancel.disabled=launch.disabled=false;
      launch.textContent='开始试拍 · '+count+' 条';
      error.textContent=e?.message||'提交失败，请稍后重试';
    }
  }
  function close(){
    if(closed)return;
    closed=true;
    image.onload=image.onerror=null;
    for(const preview of frame.querySelectorAll('img'))preview.removeAttribute('src');
    dialog.close();
    dialog.remove();
    onClose?.();
  }
  draw();
  launch.disabled=true;
  image.onload=()=>{ready=true;launch.disabled=false;};
  image.onerror=()=>{
    stage.replaceChildren();
    el(stage,'span','mt-unavailable','首帧无法读取，请检查本机图片');
  };
  image.src=settings.url;
  dialog.showModal();
  return {close};
}
