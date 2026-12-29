import {request} from './workspace.js';

// A package can be much larger than the tab's memory budget. Use the native
// download manager or write the response directly into a file chosen by the user.
export async function download(workspace,report,archive=null){
  const owner=workspace.project;
  const id=owner.id;
  const name=(archive||owner).title.replace(/[<>:"/\\|?*]/g,'_').slice(0,75)+'.yukii.zip';
  const handle=window.showSaveFilePicker?await window.showSaveFilePicker({
    suggestedName:name,
    types:[{description:'YukiiFrame 项目包',accept:{'application/zip':['.zip']}}]
  }):null;
  if(workspace.project!==owner)throw Error('当前项目已变化，请重新导出');
  if(!archive){
    report('正在保存项目…');
    await workspace.flush();
  }
  if(workspace.project!==owner||!owner.id||(archive&&owner.id!==id))throw Error('项目已变化，请重新导出');
  const url='/api/projects/'+owner.id+(archive?'/snapshots/'+archive.id:'')+'/bundle?version='+(archive||owner).version;
  report('正在整理素材和剪辑…');
  if(!handle){
    const a=document.createElement('a');
    a.download=name;
    a.href=url;
    a.click();
    return '已交给浏览器下载，请查看下载列表';
  }
  const response=await fetch(url,{cache:'no-store'});
  if(!response.ok){
    const error=await response.json().catch(()=>null);
    const failure=Error(error?.error||'打包失败，请检查本地服务');
    failure.checkMedia=!archive&&[400,404].includes(response.status);
    throw failure;
  }
  if(!response.headers.get('Content-Type')?.startsWith('application/zip')||!response.body){
    throw Error('服务返回的项目包无效');
  }
  const length=Number(response.headers.get('Content-Length'));
  let done=0;
  const meter=new TransformStream({
    transform(chunk,controller){
      done+=chunk.byteLength;
      report(length?'写入项目包 '+Math.floor(100*done/length)+'%':'正在写入项目包…');
      controller.enqueue(chunk);
    },
    flush(){
      if(!done||(length&&length!==done))throw Error('传输不完整，请重试');
    }
  });
  await response.body.pipeThrough(meter).pipeTo(await handle.createWritable());
  return '项目包已保存';
}

// Both the file picker and a desktop drop create a copy. Never navigate away
// from another project if the user switches while a large upload is running.
export async function importBundle(source,report,switchProject,stillCurrent){
  if(source.size>4*1024**3)throw Error('单个项目包不能超过 4 GiB');
  report('正在校验项目包和媒体文件…');
  const copy=await request('bundles',source.slice(0,source.size,'application/zip'));
  if(!/^[a-f0-9]{32}$/.test(copy.id))throw Error('未收到项目编号，请检查项目列表');
  if(stillCurrent())await switchProject(copy.id);
  return '已导入 '+copy.title;
}

export function transferTools({section,workspace,switchProject,notify,ready,check}){
  const controls=document.createElement('div');
  controls.className='row';
  const send=document.createElement('button');
  send.textContent='导出项目包';
  const receive=document.createElement('button');
  receive.textContent='导入项目包';
  controls.append(send,receive);
  const status=document.createElement('small');
  status.className='note';
  status.role='status';
  status.textContent='项目包包含当前画布、素材、提示词和剪辑。导入会创建副本。';
  const inspect=document.createElement('button');
  inspect.textContent='深度检查项目素材';
  inspect.className='transfer-check';
  inspect.hidden=true;
  inspect.onclick=check;
  section.append(controls,status,inspect);
  async function perform(task){
    if(send.disabled||!ready())return;
    const original=status.textContent;
    inspect.hidden=true;
    send.disabled=receive.disabled=true;
    try{
      const text=await task(message=>{status.textContent=message;});
      status.textContent=text;
      notify(text);
    }catch(e){
      if(e.name==='AbortError'){status.textContent=original;return;}
      status.textContent=e.message||'项目包处理失败';
      inspect.hidden=!check||!e.checkMedia;
      notify(status.textContent);
    }finally{send.disabled=receive.disabled=false;}
  }
  send.onclick=()=>perform(report=>download(workspace,report));
  receive.onclick=()=>{
    const file=document.createElement('input');
    file.type='file';
    file.accept='.zip,application/zip';
    const owner=workspace.project;
    file.onchange=()=>{
      const source=file.files[0];
      if(!source)return;
      perform(report=>importBundle(source,report,switchProject,
        ()=>owner===workspace.project&&controls.isConnected&&!section.parentElement.hidden));
    };
    file.click();
  };
}
