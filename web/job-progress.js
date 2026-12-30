const stages={
  queued:['排队中','轮到此任务后会自动开始'],
  loading:['加载模型','首次加载模型可能需要较长时间'],
  sampling:['正在采样','逐步生成画面，每步用时可能不同'],
  decoding:['正在解码','采样完成，正在还原画面'],
  saving:['正在保存','正在写入本机，完成后即可预览'],
  cancelling:['正在取消','已请求取消，等待当前步骤结束']
};

function duration(seconds){
  if(!Number.isFinite(seconds)||seconds<0)return '';
  const whole=Math.floor(seconds),minutes=Math.floor(whole/60);
  if(minutes>=60)return Math.floor(minutes/60)+' 小时 '+minutes%60+' 分';
  if(minutes)return minutes+' 分 '+whole%60+' 秒';
  return whole+' 秒';
}

const reasons={
  busy:'显卡忙',memory:'可用显存不足',both:'显卡忙，可用显存不足',
  recovering:'恢复检查中',checking:'正在检查显卡状态'
};

function gpuWait(activity){
  const wait=activity.gpu_wait??{};
  const {reason,free_mb,total_mb,utilization,required_mb,clear_samples,required_samples}=wait;
  let hint=typeof reason==='string'&&Object.hasOwn(reasons,reason)?reasons[reason]:reasons.checking;
  if(reason==='recovering'&&Number.isSafeInteger(clear_samples)&&Number.isSafeInteger(required_samples)&&
     clear_samples>=0&&required_samples>0&&clear_samples<=required_samples)
    hint+=' · '+clear_samples+'/'+required_samples;
  const metrics=[hint];
  if(Number.isFinite(utilization)&&utilization>=0&&utilization<=100)
    metrics.push('占用 '+Math.round(utilization)+'%');
  if(Number.isFinite(free_mb)&&free_mb>=0){
    const total=Number.isFinite(total_mb)&&total_mb>=free_mb&&total_mb>0?' / '+Math.round(total_mb):'';
    metrics.push('可用显存 '+Math.round(free_mb)+total+' MB');
  }
  if(Number.isFinite(required_mb)&&required_mb>0)metrics.push('需要 '+Math.round(required_mb)+' MB');
  const time=duration(activity.elapsed);
  return {stage:'waiting_gpu',label:'等待显卡',step:'',elapsed:time?'已等 '+time:'',
    hint,slow:false,title:metrics.join(' · ')};
}

// Never infer a stage or an ETA from the progress bar. For a batch it
// represents the whole batch, while activity belongs to the current take.
export function describeJobProgress(job){
  const a=job?.activity;
  if(!a||['done','cancelled','failed','error'].includes(job.status))return null;
  const stage=job.cancelling||job.cancel_requested||job.status==='cancelling'?'cancelling':a.stage;
  if(stage==='waiting_gpu')return gpuWait(a);
  if(typeof stage!=='string'||!Object.hasOwn(stages,stage))return null;
  const [label,defaultHint]=stages[stage];
  const queued=stage==='queued';
  const slow=!queued&&stage!=='cancelling'&&Number.isFinite(a.quiet)&&a.quiet>=30;
  let hint=defaultHint;
  if(queued&&Number.isSafeInteger(a.ahead)&&a.ahead>=0){
    hint=a.ahead?'前面有 '+a.ahead+' 个任务，轮到后自动开始':'已到队首，等待调度';
  }else if(slow){
    hint='这一步用时较长，可继续等待或取消任务';
  }
  let step='';
  if(!queued&&(stage!=='cancelling'||a.step>0)&&Number.isSafeInteger(a.steps)&&a.steps>0){
    if(Number.isSafeInteger(a.step)&&a.step>=0&&a.step<=a.steps&&stage!=='loading'){
      step=a.step+' / '+a.steps+' 步';
    }else if(stage!=='cancelling')step='共 '+a.steps+' 步';
  }
  if(job.h3&&job.segments>1&&!queued&&Number.isInteger(job.h3_completed)){
    const resumed=job.h3_resumed?'已恢复 '+job.h3_resumed+' 段 · ':'';
    hint=resumed+'已保存 '+job.h3_completed+' / '+job.segments+' 段 · 中断后用相同设置重新生成可续推';
  }
  // Queue snapshots use zero until the worker starts its clock.
  const time=queued&&a.elapsed===0?'':duration(a.elapsed);
  const elapsed=time?(queued?'已等 ':'已用 ')+time:'';
  return {stage,label,step,elapsed,hint,slow};
}

export function renderJobProgress(root,job,openDevice){
  const detail=describeJobProgress(job);
  let panel=root.querySelector('.job-progress');
  if(!detail){
    panel?.remove();
    return;
  }
  if(!panel){
    const pad=root.querySelector('.pad');
    if(!pad)return;
    panel=document.createElement('div');
    panel.className='job-progress';
    panel.setAttribute('role','group');
    panel.setAttribute('aria-label','当前任务进度');
    for(const key of ['stage','step','elapsed','hint']){
      const text=document.createElement('span');
      text.className='jp-'+key;
      // Only meaningful changes are announced, never the elapsed clock
      // or the stream of individual sampling steps.
      if(key==='hint')text.setAttribute('role','status');
      panel.append(text);
    }
    pad.insertBefore(panel,pad.querySelector('.cancel-task'));
  }
  if(panel.dataset.stage!==detail.stage)panel.dataset.stage=detail.stage;
  panel.classList.toggle('jp-slow',detail.slow);
  [detail.label,detail.step,detail.elapsed,detail.hint].forEach((value,i)=>{
    const text=panel.children[i];
    if(text.textContent!==value)text.textContent=value;
  });
  const hint=panel.querySelector('.jp-hint');
  if(detail.title)hint.title=detail.title;
  else hint.removeAttribute('title');
  let device=panel.querySelector('.jp-device');
  if(detail.stage==='waiting_gpu'&&typeof openDevice==='function'){
    if(!device){
      device=document.createElement('button');
      device.type='button';
      device.className='jp-device';
      device.textContent='模型与设备';
      device.title='查看显卡状态或仅本次运行';
      panel.append(device);
    }
    device.onclick=()=>openDevice();
  }else device?.remove();
}
