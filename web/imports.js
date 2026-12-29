// A batch is staged in selection order. No canvas nodes are added until the
// whole batch has succeeded or the user explicitly accepts a partial result.
const maxBytes=1024**3;
const displaySize=bytes=>bytes<1024?bytes+' B':bytes<1024**2?(bytes/1024).toFixed(1)+' KiB':
  (bytes/1024**2).toFixed(1)+' MiB';

export function upload(file,signal,onProgress=()=>{}){
  return new Promise((resolve,reject)=>{
    if(!file.size)throw Error('空文件');
    if(file.size>maxBytes)throw Error('单个素材不能超过 1 GiB');
    const xhr=new XMLHttpRequest();
    xhr.open('POST','/api/assets');
    xhr.responseType='json';
    xhr.setRequestHeader('Content-Type',file.type||'application/octet-stream');
    xhr.setRequestHeader('X-File-Name',encodeURIComponent(file.name||'素材'));
    const abort=()=>xhr.abort();
    let timer;
    function finish(error,value){
      clearTimeout(timer);
      signal.removeEventListener('abort',abort);
      if(error)reject(error);
      else resolve(value);
    }
    function progress(loaded){
      // Give the loopback server time to validate and persist large files.
      // Only inactivity times out, not a long upload that is making progress.
      clearTimeout(timer);
      timer=setTimeout(()=>{
        finish(Error('本机服务长时间未响应，请检查磁盘空间或重试'));
        xhr.abort();
      },120000);
      onProgress(loaded);
    }
    xhr.upload.onprogress=e=>progress(Math.min(file.size,e.loaded));
    xhr.upload.onload=()=>progress(file.size);
    xhr.onload=()=>{
      const value=xhr.response;
      if(xhr.status!==200)return finish(Error(value?.error||'本机服务返回 '+xhr.status));
      if(!/^[a-f0-9]{64}$/.test(value?.id)||value.url!=='/api/assets/'+value.id||
         !['image','video','audio'].includes(value.kind)||typeof value.name!=='string'||
         value.size_bytes!==file.size)return finish(Error('素材回执不完整，请重试'));
      finish(null,value);
    };
    xhr.onabort=()=>finish(Error('已取消导入'));
    xhr.onerror=()=>finish(Error('未收到本机服务的响应'));
    signal.addEventListener('abort',abort,{once:true});
    try{
      progress(0);
      xhr.send(file);
    }catch(e){finish(e);}
  });
}

export function createImporter(host,notify){
  const $=name=>host.querySelector('.in-'+name);
  const waiting=[];
  let active;
  function advance(){
    active=null;
    host.hidden=true;
    $('failures').replaceChildren();
    if(waiting.length){
      active=waiting.shift();
      start(active);
    }
  }
  function clear(){
    waiting.length=0;
    active?.controller.abort();
    advance();
  }
  // A completed drop can open a modal. Keep subsequent batches in order
  // until that decision is made, even if a different dialog opened mid-upload.
  function defer(batch,resume){
    const dialog=document.querySelector('dialog[open]');
    if(!dialog)return false;
    host.hidden=true;
    dialog.addEventListener('close',()=>{
      if(active===batch)resume(batch);
    },{once:true,signal:batch.controller.signal});
    return true;
  }
  function insert(batch){
    if(batch!==active||defer(batch,insert))return;
    const assets=batch.entries.flatMap(e=>e.asset?[e.asset]:[]);
    try{batch.apply(assets,batch.cues);}
    catch(e){notify(e.message);}
    finally{advance();}
  }
  async function start(batch){
    if(defer(batch,start))return;
    const {entries,controller}=batch;
    // Parse the companion subtitle before uploading any media. It belongs to
    // this particular drop, including retries and explicitly accepted subsets.
    if(batch.srt&&!batch.cues){
      try{batch.cues=await window.YukiiCaptions.readSrt(batch.srt);}
      catch(e){
        if(active===batch){
          notify((e.message||'无法读取 SRT')+'，本批素材未导入');
          advance();
        }
        return;
      }
      if(active!==batch||defer(batch,start))return;
    }
    host.hidden=false;
    $('failures').replaceChildren();
    $('retry').hidden=$('keep').hidden=true;
    $('cancel').textContent='取消导入';
    $('progress').hidden=false;
    const total=entries.reduce((sum,e)=>sum+e.file.size,0);
    let done=entries.reduce((sum,e)=>sum+(e.asset?e.file.size:0),0);
    $('progress').max=total||1;
    $('progress').value=done;
    for(const [index,entry] of entries.entries()){
      if(entry.asset)continue;
      const {file}=entry;
      $('title').textContent='导入素材 · '+(index+1)+' / '+entries.length;
      $('name').textContent=file.name;
      $('name').title=file.name;
      try{
        entry.asset=await upload(file,controller.signal,loaded=>{
          if(active!==batch)return;
          $('progress').value=done+loaded;
          $('detail').textContent=(loaded===file.size?'正在校验 · ':'')+
            displaySize(done+loaded)+' / '+displaySize(total);
        });
      }catch(e){entry.error=e.message;}
      if(active!==batch)return;
      done+=file.size;
    }
    const failed=entries.filter(e=>!e.asset);
    if(!failed.length)return insert(batch);
    $('progress').hidden=true;
    $('title').textContent=failed.length+' 个文件未导入';
    $('name').textContent='已就绪 '+(entries.length-failed.length)+' / '+entries.length;
    $('name').title='';
    $('detail').textContent='重试只会重新发送失败项';
    for(const {file,error} of failed){
      const row=document.createElement('li');
      row.textContent=file.name+' · '+error;
      $('failures').append(row);
    }
    $('keep').hidden=failed.length===entries.length;
    $('retry').hidden=false;
    $('cancel').textContent='放弃本批';
  }
  $('retry').onclick=()=>{if(active&&!$('retry').hidden)start(active);};
  $('keep').onclick=()=>{if(active&&!$('keep').hidden)insert(active);};
  $('cancel').onclick=()=>{
    active?.controller.abort();
    advance();
    notify('本批素材未加入画布');
  };
  return {
    add(files,apply,srt=null){
      if(!files.length)return;
      waiting.push({entries:files.map(file=>({file})),controller:new AbortController(),apply,srt});
      if(!active)advance();
      else notify('已排队，前一批处理完毕后继续导入');
    },
    clear,
    busy:()=>!!active
  };
}
