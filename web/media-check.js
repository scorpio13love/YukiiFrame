// Keep the audit on the same origin and include inputs and historical cuts
// that the current canvas / timeline alone cannot enumerate.
const assetPath=/^\/api\/assets\/[a-f0-9]{64}$/;
const generated=/^\/outputs\/[a-f0-9]{32}(?:\.input\.png|\.png|\.mp4)$/;
const exported=/^\/exports\/[a-f0-9]{32}\.mp4$/;
const types={image:'图片',video:'视频',audio:'音频'};
const labels={pending:'等待中',checking:'读取中',ready:'可读取',missing:'缺失',unavailable:'不可用',
  slow:'读取超时',failed:'读取失败',invalid:'引用无效',empty:'文件为空',restored:'已找回',cancelled:'已停止'};
const problem=status=>!['pending','checking','ready','restored'].includes(status);
const recoverable=item=>item.status==='missing'&&assetPath.test(item.url);

export function inventory(doc){
  const records=new Map();
  function add(asset,usage,node){
    const url=asset?.url;
    if(!url||typeof url!=='string')return;
    let entry=records.get(url);
    if(!entry){
      const group=assetPath.test(url)?'原件':generated.test(url)?'生成文件':exported.test(url)?'成片':'其他';
      entry={url,group,name:doc.assetInfo?.[url]?.name||'',kind:null,uses:new Map(),status:'pending'};
      records.set(url,entry);
    }
    if(!entry.name&&typeof asset.name==='string')entry.name=asset.name;
    if(!entry.size&&Number.isSafeInteger(asset.size_bytes)&&asset.size_bytes>0)entry.size=asset.size_bytes;
    if(!entry.kind&&Object.hasOwn(types,asset.kind))entry.kind=asset.kind;
    if(node&&!entry.nodeId)entry.nodeId=node.id;
    entry.uses.set(usage,(entry.uses.get(usage)||0)+1);
  }
  function sequence(seq,tag){
    for(const track of ['clips','overlays','cutaways','audio']){
      for(const item of seq?.[track]||[])add(item,tag);
    }
  }
  for(const asset of doc.assets)add(asset,'素材库');
  for(const n of doc.nodes){
    if(n.type==='asset')add(n.asset,'画布',n);
    if(n.type==='gen')for(const take of n.versions){
      add(take,'生成版本',n);
      if(take.params?.url)add({url:take.params.url,kind:'image'},'参考图',n);
    }
  }
  sequence(doc.timeline,'时间线');
  for(const movie of doc.exports||[]){
    add({url:movie.url,kind:'video',name:'导出成片'},'导出记录');
    sequence(movie.sequence,'历史剪辑');
  }
  for(const url of Object.keys(doc.assetInfo||{}))if(!records.has(url))add({url},'素材信息');
  return [...records.values()];
}

// A real one-byte read tests the same HTTP range path as a video seek.
// It does not certify decodability or hash every gigabyte of a project.
export async function probeFile(url,signal,timeout=12000){
  if(!assetPath.test(url)&&!generated.test(url)&&!exported.test(url))return 'invalid';
  if(signal.aborted)return 'cancelled';
  const attempt=new AbortController();
  const cancel=()=>attempt.abort();
  signal.addEventListener('abort',cancel,{once:true});
  const timer=setTimeout(cancel,timeout);
  try{
    const response=await fetch(url,{signal:attempt.signal,cache:'no-store',redirect:'error',
      headers:{Range:'bytes=0-0'}});
    const range=response.headers.get('Content-Range');
    if(response.status!==206||!/^bytes 0-0\/[1-9]\d*$/.test(range)){
      await response.body?.cancel();
      if(response.status===404)return assetPath.test(url)?'missing':'unavailable';
      if(response.status===416&&range==='bytes */0')return 'empty';
      return 'failed';
    }
    return (await response.arrayBuffer()).byteLength===1?'ready':'failed';
  }catch{
    return signal.aborted?'cancelled':attempt.signal.aborted?'slow':'failed';
  }finally{
    clearTimeout(timer);
    signal.removeEventListener('abort',cancel);
  }
}

function add(parent,tag,cls,text){
  const el=document.createElement(tag);
  if(cls)el.className='mh-'+cls;
  if(text)el.textContent=text;
  parent.append(el);
  return el;
}
function button(parent,cls,text,action){
  const el=add(parent,'button',cls,text);
  el.type='button';
  el.onclick=action;
  return el;
}
const usage=item=>[...item.uses].map(([place,count])=>place+(count>1?' × '+count:'')).join(' · ');

export function openMediaCheck({doc,locate,restore,refreshed,close}){
  const dialog=add(document.body,'dialog');
  dialog.id='mediaCheck';
  dialog.setAttribute('aria-labelledby','mh-title');
  const header=add(dialog,'header');
  add(header,'strong',null,'检查项目素材').id='mh-title';
  button(header,'close','×',dispose).ariaLabel='关闭素材检查';
  const body=add(dialog,'div','body');
  const banner=add(body,'div','banner');
  const summary=add(banner,'strong','status');
  summary.setAttribute('role','status');
  const meter=add(banner,'progress','progress');
  meter.setAttribute('aria-label','检查进度');
  const guide=add(banner,'p','guide');
  const bar=add(body,'div','bar');
  const filters=['全部','需处理','可找回'].map((label,i)=>button(bar,'filter',label,()=>{
    filter=i;render();
  }));
  const search=add(bar,'input','query');
  search.type='search';
  search.placeholder='搜索名称或用途';
  search.ariaLabel='搜索名称或用途';
  search.oninput=()=>render();
  const list=add(body,'div','list');
  const log=add(body,'div','log');
  log.hidden=true;
  log.setAttribute('role','status');
  const footer=add(dialog,'footer');
  const note=add(footer,'span','note');
  const actions=add(footer,'div','actions');
  const stop=button(actions,'stop','停止',()=>task?.abort());
  const again=button(actions,'again','重新检查',()=>scan());
  const retry=button(actions,'retry','重试异常项',()=>scan(true));
  const picker=add(dialog,'input','files');
  picker.type='file';picker.multiple=true;picker.hidden=true;
  const upload=button(actions,'restore','选择原件找回',()=>picker.click());
  let entries=[],filter=0,task,closed=false,frame,uploading=false;
  const touched=new Set();
  function render(){
    const busy=!!task;
    const done=entries.filter(x=>!['pending','checking'].includes(x.status));
    const problems=done.filter(x=>problem(x.status));
    const missing=problems.filter(recoverable);
    const good=done.length-problems.length;
    meter.max=entries.length||1;
    meter.value=done.length;
    meter.hidden=!busy||uploading;
    summary.textContent=busy&&!uploading?'正在读取 '+done.length+' / '+entries.length+' 个文件':
      '共 '+entries.length+' 个文件 · '+good+' 可读取 · '+problems.length+' 需处理';
    guide.textContent=missing.length?
      '可一次选择多个原件，按文件内容匹配。文件名可以不同，已有文件不会被覆盖。':
      problems.some(x=>x.status==='unavailable')?'生成结果或成片不可用，请重试或从本机备份恢复。':
      '逐个检查本机文件能否读取首字节，包含历史版本、参考图与剪辑。不检查完整解码或画质。';
    filters.forEach((btn,i)=>{
      btn.setAttribute('aria-pressed',String(filter===i));
      btn.textContent=['全部','需处理','可找回'][i]+' '+[entries.length,problems.length,missing.length][i];
    });
    stop.hidden=!busy;
    again.hidden=busy;
    retry.hidden=busy||!problems.length;
    upload.hidden=busy||!missing.length;
    note.textContent=uploading?'找回后供引用同一原件的项目使用':busy?'停止检查不会改动剪辑':'同一文件只检查一次';
    const needle=search.value.trim().toLowerCase();
    const visible=[entries,problems,missing][filter].filter(x=>
      [x.name,x.group,types[x.kind],usage(x)].join(' ').toLowerCase().includes(needle));
    if(!busy)visible.sort((a,b)=>Number(problem(b.status))-Number(problem(a.status)));
    // Retain rows when only progress changes, including their focus and scroll position.
    const unchanged=list.children.length===visible.length&&visible.every((v,i)=>list.children[i]===v.row);
    if(!unchanged)list.replaceChildren(...visible.map(x=>x.row));
    if(!visible.length){
      list.replaceChildren();
      add(list,'div','empty',!entries.length?'当前项目尚无素材':needle?'没有匹配的素材':
        filter===1?'没有待处理的文件':'没有可找回的原件');
    }
    for(const entry of visible){
      if(entry.row.dataset.state===entry.status)continue;
      entry.row.dataset.state=entry.status;
      entry.badge.textContent=labels[entry.status];
    }
  }
  function schedule(){
    if(!frame&&!closed)frame=requestAnimationFrame(()=>{frame=null;render();});
  }
  function row(item){
    const r=item.row=document.createElement('div');
    r.className='mh-row';
    add(r,'span','kind',types[item.kind]||'文件');
    const info=add(r,'div','info');
    const short=item.url.split('/').pop().slice(0,8);
    const title=add(info,'strong',null,item.name||item.group+' · '+short);
    title.dir='auto';
    title.title=title.textContent;
    const size=item.size?(item.size>=1048576?(item.size/1048576).toFixed(1)+' MiB':Math.ceil(item.size/1024)+' KiB'):'';
    const detail=add(info,'small',null,[item.group,size,usage(item)].filter(Boolean).join(' · '));
    detail.title=detail.textContent;
    item.badge=add(r,'span','badge');
    if(item.nodeId){
      const show=button(r,'locate','定位',()=>{
        if(uploading)return;
        dispose();
        locate(item.nodeId);
      });
      show.ariaLabel='在画布定位 '+title.textContent;
    }
  }
  async function scan(failedOnly=false){
    if(task||closed)return;
    const unavailable=new Set(entries.filter(x=>problem(x.status)).map(x=>x.url));
    if(!failedOnly){
      entries=inventory(doc);
      entries.forEach(row);
      log.hidden=true;
      filter=0;
    }
    const pending=entries.filter(x=>!failedOnly||problem(x.status));
    for(const entry of pending)entry.status='pending';
    const controller=task=new AbortController();
    const {signal}=controller;
    let next=0;
    async function work(){
      while(next<pending.length&&!signal.aborted){
        const entry=pending[next++];
        entry.status='checking';
        schedule();
        entry.status=await probeFile(entry.url,signal);
        if(entry.status==='ready'&&unavailable.has(entry.url))touched.add(entry.url);
        schedule();
      }
    }
    render();
    await Promise.all(Array.from({length:Math.min(4,pending.length)},work));
    if(closed)return;
    for(const entry of pending)if(entry.status==='pending')entry.status='cancelled';
    task=null;
    render();
  }
  picker.onchange=async()=>{
    const files=[...picker.files];
    picker.value='';
    if(task||!files.length||closed)return;
    const control=task=new AbortController();
    const {signal}=control;
    uploading=true;
    log.hidden=false;
    let found=0,unmatched=0,existing=0,reason='';
    const missing=new Map(entries.filter(recoverable).map(e=>[e.url,e]));
    render();
    try{
      for(let i=0;i<files.length&&missing.size&&!signal.aborted;i++){
        log.textContent='正在核对 '+(i+1)+' / '+files.length+' · '+files[i].name;
        const result=await restore(files[i],signal);
        if(!result){unmatched++;continue;}
        if(result.exists){existing++;continue;}
        touched.add(result.url);
        const row=missing.get(result.url);
        if(!row)continue;
        missing.delete(row.url);
        found++;
        row.status=await probeFile(row.url,signal);
        if(row.status==='ready')row.status='restored';
        schedule();
      }
    }catch(err){
      if(!signal.aborted)reason=err.message;
    }finally{
      if(!closed){
        task=null;uploading=false;
        log.textContent=['已找回 '+found+' 个原件',unmatched?'未匹配 '+unmatched+' 个文件':'',
          existing?'跳过 '+existing+' 个已有文件':'',signal.aborted?'已停止，请重新检查':reason].filter(Boolean).join(' · ');
        if(!missing.size)filter=0;
        render();
      }
    }
  };
  function dispose(){
    if(closed)return;
    closed=true;
    task?.abort();
    cancelAnimationFrame(frame);
    dialog.close();
    dialog.remove();
    close();
    if(touched.size)refreshed(touched);
  }
  dialog.onkeydown=dialog.onkeyup=e=>e.stopPropagation();
  dialog.oncancel=e=>{e.preventDefault();dispose();};
  dialog.onclose=dispose;
  dialog.showModal();
  scan();
  return {close:dispose};
}
