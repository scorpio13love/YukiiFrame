// Capture a saved project revision for a whole pass, including retries.
// The server resolves only media referenced by that project.
function allow(headers,key,urls){
  if(!urls?.length)return;
  if(urls.length>64||urls.some(url=>!/^\/api\/assets\/[0-9a-f]{64}$/.test(url))){
    throw Error('请重新检查需要修复的原件');
  }
  headers[key]=urls.map(url=>url.slice(-64)).join(',');
}

export function mediaRequests(workspace,isCurrent){
  const check=signal=>{
    signal.throwIfAborted();
    if(!isCurrent())throw Error('项目已切换，请重新检查');
  };
  async function revision(signal){
    check(signal);
    await workspace.flush();
    check(signal);
    const {id,version}=workspace.project;
    if(!id||!version)throw Error('请先保存当前项目');
    return async(action,body,headers,signal)=>{
      check(signal);
      const response=await fetch('/api/projects/'+id+'/'+action+'?version='+version,{
        method:'POST',body,headers,signal,redirect:'error'
      });
      check(signal);
      if(action==='recover'){
        if(response.status===422)return null;
        if(response.status===409&&response.headers.get('X-Yukii-Recovery')==='exists')return {exists:true};
      }
      const data=await response.json();
      check(signal);
      if(!response.ok)throw Error(data.error||'素材处理失败，请重新检查');
      return data;
    };
  }
  async function prepare(signal){
    const send=await revision(signal);
    return async(url,abort)=>{
      const data=await send('verify',JSON.stringify({url}),{'Content-Type':'application/json'},abort);
      return data.status;
    };
  }
  return {
    prepare,
    async verify(url,signal){
      return (await prepare(signal))(url,signal);
    },
    async restore(file,signal,repairUrls,selectedMissingUrls){
      if(file.size>1024**3)throw Error('单个原件不能超过 1 GiB');
      const headers={'Content-Type':'application/octet-stream'};
      allow(headers,'X-Yukii-Repair',repairUrls);
      if(selectedMissingUrls){
        if(selectedMissingUrls.length)allow(headers,'X-Yukii-Missing',selectedMissingUrls);
        else headers['X-Yukii-Missing']='-';
      }
      return (await revision(signal))('recover',file,headers,signal);
    },
    async restoreBundle(file,signal,urls,repairUrls){
      if(file.size>4*1024**3)throw Error('单个项目包不能超过 4 GiB');
      const headers={'Content-Type':'application/zip'};
      allow(headers,'X-Yukii-Missing',urls);
      allow(headers,'X-Yukii-Repair',repairUrls);
      return (await revision(signal))('recover-bundle',file,headers,signal);
    }
  };
}
