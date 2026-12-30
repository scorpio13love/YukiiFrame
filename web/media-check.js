// Keep the audit on the same origin and include inputs and historical cuts
// that the current canvas / timeline alone cannot enumerate.
const assetPath=/^\/api\/assets\/[a-f0-9]{64}$/;
const generated=/^\/outputs\/[a-f0-9]{32}(?:\.input\.png|\.png|\.mp4)$/;
const exported=/^\/exports\/[a-f0-9]{32}\.mp4$/;
const types={image:'图片',video:'视频',audio:'音频'};
const labels={pending:'等待中',checking:'读取中',ready:'可读取',missing:'缺失',unavailable:'不可用',
  slow:'读取超时',failed:'读取失败',invalid:'引用无效',empty:'文件为空',restored:'已找回',cancelled:'已停止',
  verified:'核验通过',decoded:'解码通过',changed:'摘要不符',broken:'解码失败',timeout:'检查超时',unsupported:'不支持'};
const success=status=>['ready','restored','verified','decoded'].includes(status);
const finished=status=>status!=='pending'&&status!=='checking';
const problem=status=>finished(status)&&!success(status);
const recoverable=item=>['missing','changed'].includes(item.status)&&assetPath.test(item.url);
const local=url=>assetPath.test(url)||generated.test(url)||exported.test(url);
const batchLimit=64;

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
    if(n.type==='gen'&&n.end_image)add({url:n.end_image,kind:'image'},'尾帧',n);
    if(n.type==='gen')for(const url of n.extra_images||[])add({url,kind:'image'},'补充参考图',n);
    if(n.edit_mask)add({url:n.edit_mask,kind:'image'},'重绘蒙版',n);
    if(n.type==='gen')for(const take of n.versions){
      add(take,'生成版本',n);
      if(take.params?.url)add({url:take.params.url,kind:'image'},'参考图',n);
      if(take.params?.end_image)add({url:take.params.end_image,kind:'image'},'尾帧',n);
      for(const url of take.params?.extra_images||[])add({url,kind:'image'},'补充参考图',n);
      if(take.params?.edit_mask)add({url:take.params.edit_mask,kind:'image'},'重绘蒙版',n);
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
  if(!local(url))return 'invalid';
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

// A deep result must never be inferred from a Range response. Only originals
// have a content hash, and only those paths are eligible for restoration.
async function inspect(url,verify,signal){
  if(!local(url))return 'invalid';
  const result=await verify(url,signal);
  if(['broken','timeout','unsupported','unavailable','invalid'].includes(result))return result;
  if(assetPath.test(url))return ['verified','missing','changed'].includes(result)?result:'failed';
  if(result==='missing')return 'unavailable';
  return result==='decoded'?'decoded':'failed';
}

export async function checkEntries(entries,{deep,verify,prepare,signal,update=()=>{}}){
  if(!entries.length)return;
  for(const entry of entries)entry.status='pending';
  let next=0;
  async function work(){
    while(next<entries.length&&!signal.aborted){
      const entry=entries[next++];
      entry.status='checking';
      update();
      try{
        const result=deep?await inspect(entry.url,verify,signal):await probeFile(entry.url,signal);
        entry.status=signal.aborted?'cancelled':result;
      }catch(err){
        if(signal.aborted)return;
        entry.status='failed';
        throw err;
      }
      update();
    }
  }
  try{
    if(signal.aborted)return;
    if(deep){
      // Pin one project version per batch, including retries and post-repair checks.
      verify=await prepare?.(signal)??verify;
      await work();
    }else await Promise.all(Array.from({length:Math.min(4,entries.length)},work));
  }catch(err){
    if(!signal.aborted)throw err;
  }finally{
    for(const entry of entries)if(!finished(entry.status))entry.status='cancelled';
  }
}

export function recoveryPlan(entries,bundle=false,selected=new Set()){
  const missing=[],changed=[];
  for(const item of entries){
    if(!recoverable(item)||selected.size&&!selected.has(item.url))continue;
    if(item.status==='missing')missing.push(item.url);
    else changed.push(item.url);
  }
  const urls=bundle||selected.size?missing.slice(0,batchLimit):missing;
  const repairUrls=changed.slice(0,batchLimit);
  return {urls,repairUrls,moreMissing:missing.length-urls.length,moreChanged:changed.length-repairUrls.length};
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

export function openMediaCheck({doc,locate,restore,restoreBundle,verify,prepare,deep=false,refreshed,close}){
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
  const caption=add(summary,'span');
  const counts=add(summary,'span','counts');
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
  const selected=new Set();
  const scope=add(body,'div','scope');
  const selection=add(scope,'span','selected');
  selection.setAttribute('role','status');
  const clear=button(scope,'clear','取消选择',()=>{
    selected.clear();
    render();
  });
  const list=add(body,'div','list');
  const log=add(body,'div','log');
  log.hidden=true;
  log.setAttribute('role','status');
  const footer=add(dialog,'footer');
  const note=add(footer,'span','note');
  const actions=add(footer,'div','actions');
  const stop=button(actions,'stop','停止',()=>task?.abort());
  const again=button(actions,'again','快速检查',()=>scan());
  again.title='仅读取每个文件的首字节';
  const thorough=button(actions,'deep','深度检查',()=>scan(true));
  thorough.title='逐个完整解码文件，并核对原件摘要。大文件可能需要较长时间。';
  const retry=button(actions,'retry','重试异常项',()=>scan(deep,true));
  const picker=add(dialog,'input','files');
  picker.type='file';picker.multiple=true;picker.hidden=true;
  const zip=add(dialog,'input','zip');
  zip.type='file';zip.accept='.zip';zip.hidden=true;
  const bundle=button(actions,'bundle','从项目包找回',()=>zip.click());
  bundle.title='只提取匹配的原件，不导入项目。缺失和摘要不符的原件每批各最多 64 个。';
  const upload=button(actions,'restore','选择原件找回',()=>picker.click());
  let entries=[],filter=0,task,closed=false,frame,uploading=false,batch=[];
  const touched=new Set();
  function render(){
    const busy=!!task;
    const problems=entries.filter(x=>problem(x.status));
    const targets=problems.filter(recoverable);
    const changed=targets.filter(x=>x.status==='changed').length;
    const checked=entries.filter(x=>x.status==='verified').length;
    const decoded=entries.filter(x=>x.status==='decoded').length;
    const good=entries.filter(x=>success(x.status)).length;
    meter.max=batch.length||1;
    meter.value=batch.filter(x=>finished(x.status)).length;
    meter.hidden=!busy||!batch.length;
    dialog.dataset.mode=deep?'deep':'quick';
    const mode=deep?'深度检查':'快速检查';
    const passed=deep?'核验通过 '+checked+' · 仅解码通过 '+decoded:'可读取 '+good;
    caption.textContent=!meter.hidden?(uploading?'找回复检':mode)+' · '+meter.value+' / '+batch.length+' 个文件':
      mode+' · 共 '+entries.length+' 个文件';
    counts.textContent=meter.hidden?passed+' · 需处理 '+problems.length:'';
    const tips=[deep?'原件核对内容摘要并完整解码，生成文件和成片仅验证解码。':
      '仅读取首字节。深度检查可核对原件内容并完整解码，耗时较长。'];
    if(changed)tips.push('替换前会先备份摘要不符的原件。');
    if(problems.some(x=>x.status==='broken'))tips.push('解码失败的文件无法通过找回相同原件修复。');
    if(problems.some(x=>x.status==='unavailable'))tips.push('不可用的生成结果或成片请从本机备份恢复。');
    guide.textContent=tips.join('');
    filters.forEach((btn,i)=>{
      btn.setAttribute('aria-pressed',String(filter===i));
      btn.textContent=['全部','需处理','可找回'][i]+' '+[entries.length,problems.length,targets.length][i];
    });
    stop.hidden=!busy;
    again.hidden=busy;
    thorough.hidden=busy||!(verify||prepare);
    thorough.disabled=!entries.length;
    retry.hidden=busy||!problems.length;
    retry.title='对异常项重新进行'+mode;
    upload.hidden=busy||!targets.length||!restore;
    bundle.hidden=busy||!targets.length||!restoreBundle;
    note.textContent=uploading?'找回后供引用同一原件的项目使用':busy?'停止检查不会改动剪辑':'同一文件只检查一次';
    const needle=search.value.trim().toLowerCase();
    const visible=[entries,problems,targets][filter].filter(x=>
      [x.name,x.group,types[x.kind],usage(x)].join(' ').toLowerCase().includes(needle));
    scope.hidden=busy||!targets.length;
    list.classList.toggle('mh-selectable',!scope.hidden);
    clear.hidden=!selected.size;
    const hidden=selected.size-visible.filter(item=>selected.has(item.url)).length;
    selection.textContent=selected.size?'已选 '+selected.size+' 项'+(hidden?'（含隐藏 '+hidden+' 项）':'')+
      '，仅找回所选原件。':'默认匹配所有可找回原件，也可勾选指定文件。';
    if(changed>batchLimit||targets.length-changed>batchLimit)
      selection.textContent+='每次最多修复 64 项，项目包和勾选找回另可补齐前 64 个缺失项。';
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
      if(entry.pick&&!recoverable(entry)){
        entry.pick.remove();
        entry.pick=null;
        entry.row.classList.remove('mh-picked');
      }
      if(recoverable(entry)&&!entry.pick){
        const pick=entry.pick=add(entry.choice,'input','pick');
        pick.type='checkbox';
        pick.ariaLabel='选择找回 '+entry.row.querySelector('.mh-info strong').textContent;
        pick.onchange=()=>{
          if(pick.checked)selected.add(entry.url);
          else selected.delete(entry.url);
          render();
        };
      }
      if(entry.pick){
        entry.pick.checked=selected.has(entry.url);
        entry.pick.hidden=busy;
        entry.row.classList.toggle('mh-picked',!entry.pick.hidden&&entry.pick.checked);
      }
      if(entry.row.dataset.state===entry.status)continue;
      entry.row.dataset.state=entry.status;
      entry.badge.textContent=deep&&entry.status==='checking'?'检查中':
        deep&&entry.status==='failed'?'检查失败':labels[entry.status];
      entry.badge.title=entry.status==='verified'?'原件摘要相符且完整解码通过':
        entry.status==='decoded'?'完整解码通过，无原件摘要可核对':
        deep?entry.badge.textContent:'快速检查 · '+entry.badge.textContent;
    }
  }
  function schedule(){
    if(!frame&&!closed)frame=requestAnimationFrame(()=>{frame=null;render();});
  }
  function row(item){
    const r=item.row=document.createElement('div');
    r.className='mh-row';
    item.choice=add(r,'div','choice');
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
  async function check(items,signal){
    batch=items;
    const running=checkEntries(items,{signal,deep,prepare,verify,update:schedule});
    render();
    try{
      await running;
    }finally{
      for(const item of items)if(!recoverable(item))selected.delete(item.url);
    }
  }
  async function scan(nextMode=false,failedOnly=false){
    if(task||closed)return;
    const unavailable=new Set(entries.filter(x=>problem(x.status)).map(x=>x.url));
    deep=nextMode;
    log.hidden=true;
    if(!failedOnly){
      entries=inventory(doc);
      entries.forEach(row);
      filter=0;
    }
    const pending=entries.filter(x=>!failedOnly||problem(x.status));
    const controller=task=new AbortController();
    try{
      await check(pending,controller.signal);
    }catch(err){
      log.textContent=err.message||'检查中断，请重试异常项。';
      log.hidden=false;
    }finally{
      if(!closed){
        for(const item of pending)if(success(item.status)&&unavailable.has(item.url))touched.add(item.url);
        task=null;
        batch=[];
        render();
      }
    }
  }
  async function recover(input){
    const files=[...input.files];
    input.value='';
    if(task||!files.length||closed)return;
    const fromBundle=input===zip;
    const explicit=selected.size>0;
    const {urls,repairUrls,moreMissing,moreChanged}=recoveryPlan(entries,fromBundle,selected);
    const extra=[moreMissing?moreMissing+' 个缺失原件':'',moreChanged?moreChanged+' 个摘要不符的原件':'']
      .filter(Boolean).join('、');
    const remaining=extra?'本批每类最多处理 64 项。另有 '+extra+'，可勾选其余项继续找回。':'';
    if(!urls.length&&!repairUrls.length)return;
    if(repairUrls.length&&!window.confirm(
      '本次将按内容匹配并修复最多 '+repairUrls.length+' 个摘要不符的原件。'+remaining+'\n\n'+
      '替换前会先把现有文件备份到本机项目库 recovery/ 目录。所有共享这些原件的项目都会受到影响。\n\n继续找回？'
    ))return;
    const control=task=new AbortController();
    const {signal}=control;
    uploading=true;
    log.hidden=false;
    log.textContent=fromBundle?'正在从项目包中匹配原件，不会导入项目。':'正在核对原件…';
    const approved=new Set([...urls,...repairUrls]);
    const pending=new Map(entries.filter(e=>approved.has(e.url)).map(e=>[e.url,e]));
    const found=[],messages=[];
    let unmatched=0,existing=0,repaired=0;
    function accept(url){
      const entry=pending.get(url);
      if(!entry)return;
      pending.delete(url);
      touched.add(url);
      if(entry.status==='changed')repaired++;
      // A write is not proof of readability or integrity. Never keep the
      // previous "missing" / "changed" permission after a successful write.
      entry.status='pending';
      found.push(entry);
    }
    render();
    try{
      if(fromBundle){
        const result=await restoreBundle(files[0],signal,urls,repairUrls);
        for(const url of [...result.restored,...result.repaired])accept(url);
        if(!found.length)messages.push('项目包中没有可找回的匹配原件');
      }else{
        for(let i=0;i<files.length&&pending.size&&!signal.aborted;i++){
          log.textContent='正在核对 '+(i+1)+' / '+files.length+' · '+files[i].name;
          // [] is an explicit refusal to recover any missing file, whereas
          // undefined keeps legacy unrestricted matching for an empty selection.
          const result=await restore(files[i],signal,repairUrls.filter(url=>pending.has(url)),
            explicit?urls.filter(url=>pending.has(url)):undefined);
          if(!result){unmatched++;continue;}
          if(result.exists){existing++;continue;}
          accept(result.url);
        }
      }
    }catch(err){
      if(!signal.aborted)messages.push(err.message||'找回失败');
    }
    if(closed)return;
    if(found.length&&!signal.aborted){
      log.textContent='已写入 '+found.length+' 个原件，正在复检…';
      try{
        await check(found,signal);
        for(const row of found)if(row.status==='ready')row.status='restored';
      }catch(err){
        messages.push(err.message||'复检中断，请重试异常项。');
      }
    }
    if(closed)return;
    for(const item of found)if(item.status==='pending'){
      item.status='cancelled';
      selected.delete(item.url);
    }
    const issues=found.filter(item=>problem(item.status)).length;
    if(issues&&!signal.aborted)messages.push(issues+' 个原件未通过复检');
    task=null;uploading=false;batch=[];
    log.textContent=['已找回 '+found.length+' 个原件',repaired?'其中修复 '+repaired+' 个':'',
      unmatched?'未匹配 '+unmatched+' 个文件':'',existing?'跳过 '+existing+' 个已有文件':'',
      ...messages,signal.aborted?'已停止，请重新检查':'',remaining].filter(Boolean).join(' · ');
    if(!entries.some(recoverable))filter=0;
    render();
  }
  picker.onchange=()=>recover(picker);
  zip.onchange=()=>recover(zip);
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
  scan(deep);
  return {close:dispose};
}
