'use strict';
const $ = id => document.getElementById(id);
const icons = {
  chip:'M5 5h14v14H5zM9 9h6v6H9zM9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3',
  time:'M3 11a9 9 0 1 1 2 7M3 5v6h6M12 7v5l3 2',
  type:'M4 7V4h16v3M12 4v16m-4 0h8',
  copy:'M9 9h12v12H9zM15 6V3H3v12h3',
  spark:'M10 4q1 8 8 9-7 1-8 9-1-8-8-9 7-1 8-9zM18 2v6m-3-3h6',
  refresh:'M20 10a8 8 0 1 0-1 7m1-12v5h-5',
  dice:'M3 3h18v18H3zM8 8h.5m3.5 4h.5m3.5 4h.5',
  play:'M6 4l13 8-13 8Z',
  image:'M3 4h18v16H3zM3 17l6-6 4 4 3-3 5 5M15 8h1',
  download:'M4 16v4h16v-4M12 3v12l-5-5m5 5 5-5',
  pointer:'M4 3l16 10-7 1-4 7z',
  hand:'M7 12V6a1.5 1.5 0 0 1 3 0v5-7a1.5 1.5 0 0 1 3 0v7-6a1.5 1.5 0 0 1 3 0v6-4a1.5 1.5 0 0 1 3 0v8a7 7 0 0 1-13 3l-3-6q0-3 4 0',
  upload:'M4 16v4h16v-4M12 15V3L7 8m5-5 5 5',
  folder:'M2 5h8l2 2h10v13H2zM2 10h20',
  minus:'M5 12h14',plus:'M5 12h14m-7-7v14',
  fit:'M4 9V4h5m6 0h5v5m0 6v5h-5M9 20H4v-5',
  close:'M6 6l12 12M6 18 18 6'
};
document.querySelectorAll('[data-icon]').forEach(el=>{
  if(el.title) el.setAttribute('aria-label',el.title);
  el.insertAdjacentHTML('afterbegin', '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="'+icons[el.dataset.icon]+'"/></svg>');
});

// Contour illustration for the empty preview.
for(let i=0;i<27;i++){
  const pts=[];
  for(let x=-5;x<=310;x+=3){
    const y=138+i*4.6+25*Math.sin(x*.026+i*.12)+11*Math.sin(x*.04-i*.15)+2*Math.sin(x*.175+i*.07);
    pts.push(x+','+y.toFixed(1));
  }
  $('ridges').insertAdjacentHTML('beforeend','<polyline points="'+pts.join(' ')+'" fill="none" stroke="#8cefd4" opacity="'+(.48-i*.015)+'"/>');
}

let toastTimer;
function notify(msg){
  $('notice').textContent=msg;
  $('notice').hidden=false;
  clearTimeout(toastTimer);
  toastTimer=setTimeout(()=>$('notice').hidden=true,4200);
}
const key='yukiiframe.studio.v1';
let saved={};
try{saved=JSON.parse(localStorage.getItem(key))||{}}catch{}
const controls=['title','prompt','size','seed','steps','strength'];
const refs=new Map();
let inputId=saved.inputId;
for(const name of controls) if(saved[name]!=null) $(name).value=saved[name];

const canvas=$('canvas'), world=$('world'), nodes=Array.from(document.querySelectorAll('.node'));
let view=saved.view||{x:0,y:0,k:1}, selectedModel=saved.model, currentJob=saved.job;
function save(){
  // IndexedDB restores references asynchronously. Keep their coordinates on early saves.
  const state={view,model:selectedModel,job:currentJob,inputId,positions:{...saved.positions}};
  controls.forEach(id=>state[id]=$(id).value);
  nodes.forEach(n=>state.positions[n.id]=[n.offsetLeft,n.offsetTop]);
  try{
    localStorage.setItem(key,JSON.stringify(state));
    saved=state;
    $('saved').textContent='本机已保存';
  }catch{$('saved').textContent='保存失败'}
}

function position(el,x,y){
  el.style.left=x+'px';
  el.style.top=y+'px';
}
nodes.forEach((n,i)=>position(n,...(saved.positions?.[n.id]||[[0,61],[342,0],[712,4]][i])));
function draw(){
  world.style.transform='translate('+view.x+'px,'+view.y+'px) scale('+view.k+')';
  canvas.style.backgroundPosition=view.x+'px '+view.y+'px';
  canvas.style.backgroundSize=(view.k<.55?44:22)*view.k+'px '+(view.k<.55?44:22)*view.k+'px';
  $('zoom').textContent=Math.round(view.k*100)+'%';
  document.querySelectorAll('#links path').forEach((path,i)=>{
    const reference=path.id==='imageLink';
    const a=reference?refs.get(inputId)?.n:nodes[i],b=reference?$('genNode'):nodes[i+1];
    if(!a){path.removeAttribute('d');return}
    const x=a.offsetLeft+a.offsetWidth,y=a.offsetTop+a.offsetHeight/2;
    const u=b.offsetLeft,v=b.offsetTop+(reference?95:b.offsetHeight/2);
    const d=Math.max(42,Math.abs(x-u)/2);
    path.setAttribute('d', 'M'+x+' '+y+' C'+[x+d,y,u-d,v,u,v].join(' '));
  });
}
function fit(){
  const left=Math.min(...nodes.map(n=>n.offsetLeft));
  const top=Math.min(...nodes.map(n=>n.offsetTop));
  const w=Math.max(...nodes.map(n=>n.offsetLeft+n.offsetWidth))-left;
  const h=Math.max(...nodes.map(n=>n.offsetTop+n.offsetHeight))-top;
  const k=Math.max(.1,Math.min(1,(canvas.clientWidth-128)/w,(canvas.clientHeight-105)/h));
  view={k,x:(canvas.clientWidth-w*k)/2-left*k+16,y:(canvas.clientHeight-h*k)/2-top*k-15};
  draw();save();
}
function zoom(target,x=canvas.clientWidth/2,y=canvas.clientHeight/2){
  const k=Math.min(2.5,Math.max(.1,target));
  view={x:x-(x-view.x)*k/view.k,y:y-(y-view.y)*k/view.k,k};
  draw();save();
}
$('zoom').onclick=()=>zoom(1);
$('plus').onclick=()=>zoom(view.k*1.15);
$('minus').onclick=()=>zoom(view.k/1.15);
$('fit').onclick=fit;
canvas.onwheel=e=>{
  if(e.target.closest('textarea')&&!e.ctrlKey)return;
  e.preventDefault();
  zoom(view.k*Math.exp(-e.deltaY*.0014),e.clientX,e.clientY-canvas.offsetTop);
};
let hand=false,drag;
for(const id of ['pointer','hand']) $(id).onclick=()=>{
  hand=id==='hand';
  canvas.style.cursor=hand?'grab':'default';
  $('pointer').classList.toggle('active',!hand);
  $('hand').classList.toggle('active',hand);
};
canvas.onpointerdown=e=>{
  if(e.button>1)return;
  const n=hand||e.button===1?null:e.target.closest('.node');
  nodes.forEach(a=>{a.classList.toggle('selected',a===n);a.style.zIndex=a===n?'2':'1'});
  if(n&&e.target.closest('textarea,input,select,button,a,img,label'))return;
  canvas.setPointerCapture(e.pointerId);
  drag={n,x:e.clientX,y:e.clientY,left:n?n.offsetLeft:view.x,top:n?n.offsetTop:view.y};
};
canvas.onpointermove=e=>{
  if(!drag)return;
  const {n,x,y,left,top}=drag;
  if(n)position(n,left+(e.clientX-x)/view.k,top+(e.clientY-y)/view.k);
  else Object.assign(view,{x:left+e.clientX-x,y:top+e.clientY-y});
  draw();
};
canvas.onlostpointercapture=()=>{drag=null;save()};
const observer=new ResizeObserver(draw);
nodes.forEach(n=>observer.observe(n));
if(saved.view)draw();else fit();
window.addEventListener('resize',draw);
window.addEventListener('pagehide',save);

function changed(){
  $('amount').value=Number($('strength').value).toFixed(2);
  $('count').textContent=$('prompt').value.length+' 字符';
  if($('result').hidden)$('meta').textContent=$('size').value.replace('x',' × ');
  save();
}
controls.forEach(id=>$(id).oninput=changed);
changed();
$('random').onclick=()=>{$('seed').value=Math.floor(Math.random()*2147483648);save()};
$('copy').onclick=async()=>{
  try{await navigator.clipboard.writeText($('prompt').value);notify('已复制提示词')}
  catch{$('prompt').select();notify('请按 Ctrl + C 复制')}
};
document.onkeydown=e=>{
  if(e.key==='Escape')$('panel').hidden=true;
  if($('light').open)return;
  if(e.ctrlKey&&e.key==='Enter'){$('run').click();return}
  if(e.ctrlKey||e.metaKey||e.altKey||e.target.matches('input,select,textarea'))return;
  ({v:$('pointer'),h:$('hand'),f:$('fit')})[e.key.toLowerCase()]?.click();
};
function preview(url){
  $('light').querySelector('img').src=url;
  $('light').showModal();
}
$('light').onclick=()=>$('light').close();
$('result').onclick=()=>preview($('result').src);

const section=$('panel').querySelector('section');
function panel(title){
  section.replaceChildren();
  $('panel').querySelector('strong').textContent=title;
  $('panel').hidden=false;
}
$('panel').querySelector('button').onclick=()=>$('panel').hidden=true;
function add(parent,tag,text,fn){
  const el=document.createElement(tag);
  el.textContent=text;
  if(fn)el.onclick=fn;
  parent.append(el);
  return el;
}
function item(title,desc,src){
  const el=add(section,'div','');
  el.className='item';
  if(src)add(el,'img','',()=>preview(src)).src=src;
  add(el,'div',title);add(el,'small',desc);
  return el;
}

async function api(path,body){
  const res=await fetch('/api/'+path,body?{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)
  }:{cache:'no-store'});
  const data=await res.json();
  if(!res.ok)throw Error(data.error||'服务异常 '+res.status);
  return data;
}
let models=[],gpu,busy=false,releasing=false;
function sync(){
  $('run').disabled=busy||releasing||!$('model').value||Boolean(inputId&&!refs.has(inputId));
  $('run').lastChild.nodeValue=busy?'生成中…':'生成图片';
  if($('unload')){
    $('unload').disabled=busy||releasing;
    $('unload').textContent=releasing?'释放中…':'释放模型';
    $('unload').title=busy?'请等待当前任务结束':'清理本地模型占用的显存，不删除文件';
  }
}
async function scan(){
  $('refresh').disabled=true;
  try{
    ({models,gpu}=await api('models'));
    $('gpu').lastChild.nodeValue=gpu?.name?.replace('NVIDIA GeForce ','')||'本地模型';
    const ready=models.filter(m=>m.ready);
    $('model').replaceChildren(...ready.map(m=>new Option(m.name,m.id)));
    if(ready.some(m=>m.id===selectedModel))$('model').value=selectedModel;
    if(!ready.length)$('model').add(new Option('暂无可用模型',''));
    selectedModel=$('model').value;
    $('warning').hidden=ready.length>0;
    $('warning').textContent='点击顶部设备按钮查看模型兼容情况';
    save();
  }catch(e){
    $('model').replaceChildren(new Option('模型读取失败',''));
    notify(e.message);
  }finally{$('refresh').disabled=false;sync()}
}
$('refresh').onclick=scan;
$('model').onchange=()=>{selectedModel=$('model').value;save();sync()};
$('gpu').onclick=()=>{
  panel('模型与设备');
  item(gpu?.name||'本地推理',gpu?.total_mb?'可用显存 '+gpu.free_mb+' / '+gpu.total_mb+' MB':'未获取显存信息');
  const actions=add(section,'div','');
  actions.className='row';
  async function refreshPanel(){
    await scan();
    if(actions.isConnected&&!$('panel').hidden)$('gpu').click();
  }
  add(actions,'button','重新扫描模型',refreshPanel);
  add(actions,'button','释放模型',async()=>{
    releasing=true;sync();
    try{
      const {released}=await api('unload',{});
      notify(released?'模型已释放':'当前没有已加载的模型');
      await refreshPanel();
    }catch(e){notify(e.message)}
    finally{releasing=false;sync()}
  }).id='unload';
  sync();
  if(!models.length)item('还没有本地模型','请将模型放入配置的模型目录后重新扫描。');
  for(const m of models){
    const el=item(m.name,m.kind+' · '+(m.ready?'可用':m.reason||'暂不支持'));
    if(m.ready)add(el,'button','选用模型',()=>{
      $('model').value=m.id;
      $('model').onchange();$('panel').hidden=true;
    });
  }
};
const states={queued:'等待调度',running:'本地推理中',done:'已生成',error:'生成失败'};
function render(job){
  $('progress').hidden=true;
  $('state').hidden=false;
  $('state').textContent=states[job.status]||job.status;
  if(job.status==='done'&&job.image_url){
    $('state').hidden=true;
    $('result').src=job.image_url;
    $('result').hidden=false;
    $('result').onload=()=>{$('meta').textContent=$('result').naturalWidth+' × '+$('result').naturalHeight};
    $('download').hidden=false;
    $('download').href=job.image_url;
  }else if(job.status==='error'){
    notify(job.error||'本地生成失败');
  }else if(['running','queued'].includes(job.status)){
    $('progress').hidden=false;
    $('progress').value=job.progress||0;
    if(job.progress)$('state').textContent+=' '+Math.round(job.progress*100)+'%';
  }
}
async function watch(id){
  busy=true;sync();
  try{
    while(true){
      const job=await api('jobs/'+encodeURIComponent(id));
      render(job);
      if(job.status==='error'||job.status==='done')break;
      await new Promise(resolve=>setTimeout(resolve,850));
    }
  }catch(e){render({status:'error',error:e.message})}
  finally{busy=false;sync()}
}
$('run').onclick=async()=>{
  const prompt=$('prompt').value.trim();
  if(prompt.length>2000)return notify('提示词不能超过 2000 个字符');
  if(!prompt){$('prompt').focus();return notify('请填写提示词')}
  for(const id of ['steps','seed']){
    $(id).required=true;
    if(!$(id).reportValidity())return;
  }
  const [width,height]=$('size').value.split('x').map(Number);
  busy=true;sync();
  try{
    const args={prompt,model_id:$('model').value,width,height,
      steps:Number($('steps').value),seed:Number($('seed').value)};
    if(inputId){
      args.strength=Number($('strength').value);
      const kind=models.find(m=>m.id===args.model_id)?.kind;
      if(kind==='LCM'&&args.steps>Math.floor(50*args.strength)){
        throw Error('当前 LCM 强度下推理步数最多为 '+Math.floor(50*args.strength));
      }
      if(['SD','SDXL'].includes(kind)&&args.steps*args.strength<1){
        throw Error('当前强度下推理步数至少为 '+Math.ceil(1/args.strength));
      }
      args.image=await encodeInput(refs.get(inputId).url);
    }
    const job=await api('jobs',args);
    currentJob=job.id;save();
    await watch(job.id);
  }catch(e){busy=false;sync();notify(e.message)}
};
$('history').onclick=async()=>{
  panel('生成历史');
  try{
    const {jobs}=await api('jobs');
    if($('panel').querySelector('strong').textContent!=='生成历史')return;
    if(!jobs.length)item('还没有任务','首次生成后，任务和参数会显示在这里。');
    jobs.forEach(j=>{
      const mode=j.mode==='img2img'?'图生图 '+j.strength:'文生图';
      const el=item(j.prompt,states[j.status]+' · '+mode+' · Seed '+j.seed+(j.error?'\n'+j.error:''),j.image_url);
      const actions=add(el,'div','');
      actions.className='row';
      if(j.status==='done'&&j.image_url){
        add(actions,'button','固定到画布',async e=>{
          const button=e.currentTarget;
          const id='job-'+j.id;
          if(refs.has(id))return locate(refs.get(id).n);
          button.disabled=true;
          try{
            const res=await fetch(j.image_url,{mode:'same-origin'});
            if(!res.ok)throw Error('读取生成结果失败');
            const file=new File([await res.blob()],'Seed '+j.seed+' · '+j.id.slice(0,6)+'.png',{type:'image/png'});
            await storeRefs([{id,file}]);
            if(actions.isConnected)$('panel').hidden=true;
            notify('已固定到画布，当前生成参数保持不变');
          }catch(e){notify(e.message)}
          finally{button.disabled=false}
        });
      }
      add(actions,'button',j.status==='error'?'复用参数':'查看并复用参数',async()=>{
        if(busy)return notify('请等待当前任务结束');
        if(j.mode==='img2img'){
          const id='input-'+j.id;
          if(!refs.has(id)){
            if(!j.input_url)return notify('缺少历史输入图，未更改当前参数');
            busy=true;sync();
            try{
              const res=await fetch(j.input_url,{mode:'same-origin'});
              if(!res.ok)throw Error();
              const file=new File([await res.blob()],'原图 '+j.id.slice(0,6)+'.png',{type:'image/png'});
              await storeRefs([{id,file}]);
            }catch{return notify('无法恢复输入图，未更改当前参数')}
            finally{busy=false;sync()}
          }
          $('strength').value=j.strength??0.65;
          useInput(id);
        }else useInput(null);
        $('prompt').value=j.prompt;$('seed').value=j.seed;
        if(j.steps)$('steps').value=j.steps;
        if(models.some(m=>m.id===j.model_id&&m.ready)){
          $('model').value=j.model_id;$('model').onchange();
        }
        const size=j.width+'x'+j.height;
        if(Array.from($('size').options).some(o=>o.value===size))$('size').value=size;
        $('panel').hidden=true;
        if(j.status!=='error'){currentJob=j.id;watch(j.id)}
        changed();
      });
    });
  }catch(e){notify(e.message)}
};
scan();
if(currentJob)watch(currentJob);

// Only the explicitly selected reference goes to the local inference service.
async function encodeInput(url){
  const image=new Image();
  image.src=url;
  await image.decode();
  const scale=Math.min(1,1536/Math.max(image.naturalWidth,image.naturalHeight));
  const surface=document.createElement('canvas');
  surface.width=Math.max(1,Math.round(image.naturalWidth*scale));
  surface.height=Math.max(1,Math.round(image.naturalHeight*scale));
  const ctx=surface.getContext('2d');
  ctx.fillStyle='white';
  ctx.fillRect(0,0,surface.width,surface.height);
  ctx.drawImage(image,0,0,surface.width,surface.height);
  return surface.toDataURL('image/jpeg',0.92);
}
function useInput(id){
  const source=refs.get(id);
  inputId=source?id:null;
  $('mode').textContent=source?'图生图':'图片生成';
  $('conditioning').hidden=$('imagePort').hidden=!source;
  if(source)$('sourceImage').src=source.url;
  else $('sourceImage').removeAttribute('src');
  refs.forEach(({n})=>{
    const active=n.id===inputId;
    n.classList.toggle('used',active);
    n.querySelector('.use').textContent=active?'取消输入':'用作输入';
  });
  changed();draw();sync();
}
$('clearInput').onclick=()=>useInput(null);
$('sourceImage').onclick=()=>preview($('sourceImage').src);
const db=indexedDB.open('yukiiframe.assets',1);
db.onerror=()=>{useInput(null);notify('参考图存储不可用')};
db.onupgradeneeded=()=>db.result.createObjectStore('refs');
db.onsuccess=()=>{
  const cursor=db.result.transaction('refs').objectStore('refs').openCursor();
  cursor.onsuccess=()=>{
    const c=cursor.result;
    if(!c){
      if(inputId&&!refs.has(inputId))notify('找不到输入图，已回到文生图');
      useInput(inputId);
      return;
    }
    attach(c.key,c.value);
    c.continue();
  };
};
function attach(id,file){
  const url=URL.createObjectURL(file);
  const n=document.createElement('article');
  n.id=id;n.className='node reference';
  const heading=add(n,'h2',id.startsWith('job-')?'固定 · '+file.name.slice(0,-4):'参考图 · '+file.name.slice(0,15));
  const remove=add(heading,'button','×',()=>{
    const tx=db.result.transaction('refs','readwrite');
    tx.objectStore('refs').delete(id);
    tx.oncomplete=()=>{
      delete saved.positions[id];
      nodes.splice(nodes.indexOf(n),1);refs.delete(id);URL.revokeObjectURL(url);n.remove();
      if(inputId===id)useInput(null);else save();
      $('panel').hidden=true;
    };
    tx.onabort=()=>notify('移除失败');
  });
  remove.title='移除参考图';
  const img=add(n,'img','',()=>preview(url));
  img.src=url;img.draggable=false;
  add(n,'button','用作输入',()=>{
    const active=inputId!==id;
    useInput(active?id:null);
    if(active)notify('已连接输入图，生成时按目标尺寸居中裁切');
  }).className='use';
  add(n,'b','').className='out';
  let slot=0,x,y;
  do{
    x=(slot%3)*345;y=490+Math.floor(slot/3)*320;slot++;
  }while(nodes.some(a=>a.offsetLeft<x+315&&a.offsetLeft+a.offsetWidth>x-15&&a.offsetTop<y+310&&a.offsetTop+a.offsetHeight>y-15));
  position(n,...(saved.positions?.[id]||[x,y]));
  refs.set(id,{url,file,n});world.append(n);nodes.push(n);
}
function locate(n){
  $('panel').hidden=true;
  view={x:canvas.clientWidth/2-n.offsetLeft-150,y:canvas.clientHeight/2-n.offsetTop-110,k:1};
  draw();save();
}
function storeRefs(pending){
  return new Promise((resolve,reject)=>{
    const tx=db.result.transaction('refs','readwrite');
    pending.forEach(o=>tx.objectStore('refs').put(o.file,o.id));
    tx.oncomplete=()=>{
      pending.forEach(o=>{if(!refs.has(o.id))attach(o.id,o.file)});
      fit();resolve();
    };
    tx.onabort=()=>reject(Error('本地图片保存失败，请检查浏览器空间'));
  });
}
function importFiles(files){
  const list=Array.from(files).filter(f=>['image/jpeg','image/png','image/webp'].includes(f.type));
  if(!list.length)return notify('请选择 PNG、JPEG 或 WebP 图片');
  storeRefs(list.map(file=>({id:crypto.randomUUID(),file})))
    .then(()=>notify('已放入画布，点击「用作输入」即可图生图'))
    .catch(e=>notify(e.message));
}
$('import').onclick=()=>$('file').click();
$('file').onchange=e=>{importFiles(e.target.files);e.target.value=''};
canvas.ondragover=e=>e.preventDefault();
canvas.ondrop=e=>{e.preventDefault();importFiles(e.dataTransfer.files)};
$('assets').onclick=()=>{
  panel('参考素材');
  add(section,'button','导入本地图片',()=>{$('file').click();$('panel').hidden=true});
  item('参考图与图生图','图片保存在当前浏览器。点击「用作输入」后，生成时将图片交给本地模型。');
  refs.forEach(({file,url,n})=>{
    const el=item(file.name,Math.ceil(file.size/1024)+' KB',url);
    const actions=add(el,'div','');
    actions.className='row';
    add(actions,'button','在画布中定位',()=>locate(n));
    add(actions,'button',n.id===inputId?'取消输入':'用作输入',()=>{
      n.querySelector('.use').click();$('panel').hidden=true;fit();
    });
  });
};

