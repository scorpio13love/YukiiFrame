// The operating system receives a random reference, never a graph or a project name.
// Only the source window holds the copy. A second window has to know the exact
// reference and share the same origin and browser storage partition to request it.
const reference=/^YukiiFrame:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const expired=()=>Error('找不到复制的节点。请保留原窗口并重新复制，再在同一浏览器中粘贴');
export function isFragmentReference(value){
  return typeof value==='string'&&reference.test(value);
}

export function createFragmentChannel(host=globalThis,timeout=3000){
  let current=null,source=null;
  function channel(key){
    try{return new host.BroadcastChannel('yukiiframe.fragment.v1.'+key);}
    catch{return null;}
  }
  function clear(){
    source?.close();
    source=null;
    current=null;
  }
  function publish(fragment,title){
    const key='YukiiFrame:'+host.crypto.randomUUID();
    clear();
    current={key,fragment,title};
    source=channel(key);
    if(source)source.onmessage=({data})=>{
      if(!current||current.key!==key||data?.type!=='request'||!isFragmentReference(data.reply))return;
      // Reply on a separate channel so concurrent paste attempts are independent.
      const target=channel(data.reply);
      if(!target)return;
      try{
        // The destination rebuilds the media-only variant from the validated graph.
        target.postMessage({key,title,branch:fragment.branch,selected:fragment.selected});
      }finally{target.close();}
    };
    return {key,shared:!!source};
  }
  async function read(key,signal){
    signal?.throwIfAborted();
    if(!isFragmentReference(key))throw expired();
    if(current?.key===key)return current;
    const reply='YukiiFrame:'+host.crypto.randomUUID();
    const request=channel(key),response=channel(reply);
    let timer,abort;
    try{
      if(!request||!response)throw Error('当前浏览器无法跨窗口传递节点，请在复制窗口切换项目后使用本窗口粘贴');
      return await new Promise((resolve,reject)=>{
        abort=()=>reject(signal.reason);
        signal?.addEventListener('abort',abort,{once:true});
        timer=setTimeout(()=>reject(expired()),timeout);
        response.onmessage=({data})=>{
          if(data?.key===key&&typeof data.title==='string'&&Array.isArray(data.selected)&&data.branch?.schema===2)
            resolve(data);
        };
        request.postMessage({type:'request',reply});
      });
    }finally{
      clearTimeout(timer);
      if(abort)signal?.removeEventListener('abort',abort);
      request?.close();
      response?.close();
    }
  }
  return {publish,read,clear,peek:()=>current};
}
