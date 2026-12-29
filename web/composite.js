// Ask the same local compositor that exports the film. Browser screenshots
// have a different size, and can include selection handles and UI overlays.
window.YukiiComposite=(()=>{
  function element(parent,tag,cls,text){
    const el=document.createElement(tag);
    if(cls)el.className=cls;
    if(text!=null)el.textContent=text;
    parent.append(el);
    return el;
  }
  async function frame(body,index,prepare,signal){
    const project=await prepare?.();
    signal.throwIfAborted();
    if(body.captions?.length&&!body.captionsHidden)
      body.captionImages=window.YukiiCaptions.images(body);
    const headers={'Content-Type':'application/json'};
    if(project)headers['X-Yukii-Project']=project;
    const response=await fetch('/api/frames?index='+index,{
      method:'POST',body:JSON.stringify(body),headers,signal
    });
    if(!response.ok||response.headers.get('Content-Type')?.split(';')[0]!=='image/png'){
      const data=await response.json().catch(()=>null);
      throw Error(data?.error||'合成失败，请检查本机服务和 FFmpeg');
    }
    return response.blob();
  }
  function open({snapshot,index,prepare,onFrame,close}){
    const {width,height,fps}=snapshot;
    const time=index/fps;
    const dialog=element(document.body,'dialog','composite');
    dialog.setAttribute('aria-labelledby','cf-heading');
    const head=element(dialog,'div','cf-head');
    element(head,'strong','','成片取帧').id='cf-heading';
    element(head,'span','','第 '+(index+1)+' 帧 · '+time.toFixed(3)+' 秒 · '+width+' × '+height);
    const exit=element(head,'button','cf-close','×');
    exit.setAttribute('aria-label','关闭成片取帧');
    const stage=element(dialog,'div','cf-stage');
    const image=element(stage,'img','cf-preview');
    image.hidden=true;
    image.alt='合成画面 · 第 '+(index+1)+' 帧';
    const status=element(stage,'div','cf-status');
    status.setAttribute('role','status');
    const foot=element(dialog,'div','cf-foot');
    const controls=element(foot,'div','cf-controls');
    const actions=element(foot,'div','cf-actions');
    const retry=element(actions,'button','cf-retry','重试');
    const save=element(actions,'a','cf-download','下载 PNG');
    save.download='YukiiFrame-'+String(index+1).padStart(5,'0')+'.png';
    const pin=element(actions,'button','cf-pin','放到画布');
    const branch=element(actions,'button','cf-branch','用此帧续拍');
    branch.title='在画布创建图生视频分支，确认后再生成';
    const abort=new AbortController();
    const {signal}=abort;
    let url,blob,pending=false;
    function layer(label,cls,enabled){
      if(!enabled)return null;
      const group=element(controls,'label');
      const input=element(group,'input',cls);
      input.type='checkbox';input.checked=true;
      group.append(label);
      input.onchange=render;
      return input;
    }
    const replacements=layer('替换镜头','cf-cutaways',snapshot.cutaways?.some(c=>!c.disabled));
    const pictures=layer('画中画','cf-overlays',snapshot.overlays?.length);
    const subtitles=layer('字幕','cf-captions',snapshot.captions?.length&&!snapshot.captionsHidden);
    if(!replacements&&!pictures&&!subtitles)element(controls,'span','','全分辨率 PNG');
    function clear(){
      image.hidden=true;
      image.removeAttribute('src');
      save.removeAttribute('href');
      if(url)URL.revokeObjectURL(url);
      url=blob=null;
    }
    function finish(){
      if(signal.aborted)return;
      abort.abort();
      clear();
      dialog.close();
      dialog.remove();
      close();
    }
    function state(wait,message=''){
      pending=wait;
      dialog.setAttribute('aria-busy',String(wait));
      status.hidden=!message;
      status.textContent=message;
      retry.hidden=wait||!!blob;
      pin.disabled=branch.disabled=wait||!blob||!onFrame;
      save.hidden=!blob;
      for(const item of [replacements,pictures,subtitles])if(item)item.disabled=wait;
    }
    async function render(){
      if(signal.aborted||pending)return;
      clear();
      state(true,'正在合成第 '+(index+1)+' 帧…');
      try{
        const body={...snapshot};
        if(replacements&&!replacements.checked)delete body.cutaways;
        if(pictures&&!pictures.checked)delete body.overlays;
        if(subtitles&&!subtitles.checked)body.captionsHidden=true;
        const result=await frame(body,index,prepare,signal);
        if(signal.aborted)return;
        image.src=url=URL.createObjectURL(result);
        await image.decode();
        if(signal.aborted)return;
        if(image.naturalWidth!==width||image.naturalHeight!==height)throw Error('合成画面尺寸不匹配');
        save.href=url;
        image.hidden=false;
        blob=result;
        state(false);
      }catch(e){
        if(signal.aborted)return;
        clear();
        state(false,e.message||'无法读取合成帧');
      }
    }
    async function add(continueShot){
      if(!blob||pending||signal.aborted)return;
      state(true,'正在放到画布…');
      try{
        const composition={index,fps,width,height,overlays:!!pictures?.checked,captions:!!subtitles?.checked};
        if(replacements)composition.cutaways=replacements.checked;
        await onFrame(blob,{clip:{name:'成片第 '+(index+1)+' 帧'},time,composition,continueShot,signal});
        finish();
      }catch(e){
        if(!signal.aborted)state(false,e.message||'无法保存本机素材，请重试');
      }
    }
    pin.onclick=()=>add(false);
    branch.onclick=()=>add(true);
    exit.onclick=finish;
    retry.onclick=render;
    dialog.oncancel=e=>{e.preventDefault();finish();};
    dialog.showModal();
    render();
    return {close:finish};
  }
  return {open,frame};
})();
