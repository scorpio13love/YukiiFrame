import {createDocument, addNode, connect, remember, record, settings} from './graph.js';

export async function request(path, data, method=data===undefined?'GET':'POST', options={}) {
  const init={method,cache:'no-store',...options};
  if (data instanceof Blob) {
    init.body=data;
    init.headers={'Content-Type':data.type||'application/octet-stream',
      'X-File-Name':encodeURIComponent(data.name||'素材')};
  } else if (data!==undefined) {
    init.body=JSON.stringify(data);
    init.headers={'Content-Type':'application/json'};
  }
  const response=await fetch('/api/'+path,init);
  if (!response.ok) {
    const result=await response.json().catch(()=>null);
    throw Object.assign(new Error(result?.error||'本地服务请求失败 '+response.status),
                        {status:response.status});
  }
  // An incomplete 2xx response is not an acknowledgement. Do not clear drafts.
  return response.json();
}

const currentKey='yukiiframe.current.v2';
const draftKey='yukiiframe.draft.v2';
const legacyKey='yukiiframe.studio.v1';

function read(key,scope='localStorage') {
  try {return JSON.parse(globalThis[scope].getItem(key));} catch {return null;}
}
function write(key,data,scope='localStorage') {
  try {globalThis[scope].setItem(key,JSON.stringify(data));return true;} catch {return false;}
}

async function legacyFiles(){
  return new Promise((resolve,reject)=>{
    const db=indexedDB.open('yukiiframe.assets');
    db.onerror=()=>reject(Error('无法读取旧版参考图'));
    db.onsuccess=()=>{
      const store=db.result;
      if(!store.objectStoreNames.contains('refs')){store.close();resolve([]);return;}
      const tx=store.transaction('refs','readonly');
      const entries=[];
      const cursor=tx.objectStore('refs').openCursor();
      cursor.onsuccess=()=>{
        const c=cursor.result;
        if (c) {entries.push({id:c.key,file:c.value});c.continue();}
      };
      tx.oncomplete=()=>{store.close();resolve(entries);};
      tx.onabort=()=>reject(Error('读取旧版参考图失败'));
    };
  });
}

// Read only. The old IndexedDB and localStorage keys remain intact.
async function migrate(old, notify) {
  const document=createDocument();
  const [text,gen]=document.nodes;
  if (old.prompt!=null) text.prompt=old.prompt;
  Object.assign(gen,{model:old.model||'',steps:Number(old.steps||4),size:old.size||'512x512',
                     seed:Number(old.seed||0),strength:Number(old.strength||.65)});
  try {
    for (const {id,file} of await legacyFiles()){
      const asset=await request('assets',file);
      remember(document,asset);
      const n=addNode(document,'asset',0,500,{id,asset});
      if (id===old.inputId) connect(document,n,gen);
    }
  } catch {notify('部分旧素材未能迁移，原浏览器副本已保留');}
  for (const n of document.nodes) {
    if (old.positions?.[n.id]) [n.x,n.y]=old.positions[n.id];
  }
  if (old.job) {
    try {
      const job=await request('jobs/'+encodeURIComponent(old.job));
      if (job.status==='done') record(document,gen,job,{...settings(document,gen),prompt:job.prompt});
    } catch {notify('旧任务不可用，已保留提示词与参数');}
  }
  return {title:old.title||'未命名项目',document};
}

export class Workspace {
  constructor(status,notify) {
    this.status=status;
    this.notify=notify;
    this.serial=0;
    this.saved=0;
    this.epoch=0;
  }
  async start(linkedId=null){
    // Prefer this tab's project on reload. Local storage also covers a browser restart.
    const session=read(currentKey,'sessionStorage');
    const id=session ? session.id : read(currentKey);
    const ownDraft=read(draftKey,'sessionStorage');
    this.recovered=null;
    this.linkMissing=false;
    this.linked=/^[a-f0-9]{32}$/.test(linkedId);
    const hasDraft=!!(session && ownDraft?.document && ownDraft.id===session.id);
    if(this.linked&&!hasDraft){
      // A copied project link must not import another window's uncommitted edits.
      try {return await request('projects/'+linkedId);}
      catch(e) {
        if(e.status!==404)throw e;
        this.linkMissing=true;
        this.notify('找不到链接指定的项目');
      }
    }
    let project;
    if (id && !(this.linkMissing && id===linkedId)) {
      try {project=await request('projects/'+id);}
      catch(e) {
        if (e.status!==404) throw e;
        this.notify('原项目文件不可用');
      }
    }
    const draft=session?ownDraft:this.linked?null:read(draftKey);
    if (draft?.document && draft.id===id) {
      const differs=!project || draft.title!==project.title ||
        JSON.stringify(draft.document)!==JSON.stringify(project.document);
      if (differs) {
        if (!id || (project && draft.version===project.version)) {
          project={id,version:draft.version,title:draft.title,document:draft.document};
        } else {
          // The on-disk project was replaced or removed since the draft was saved.
          project={title:draft.title.slice(0,140)+' · 恢复副本',document:draft.document};
        }
        this.recovered=project;
      }
    }
    if (!project && !id && !this.linked && read(legacyKey)) project=await migrate(read(legacyKey),this.notify);
    return project||{title:'未命名项目',document:createDocument()};
  }
  activate(project){
    clearTimeout(this.timer);
    this.epoch++;
    this.pending=null;
    this.project=project;
    this.saved=this.serial;
    const previous=read(draftKey,'sessionStorage');
    this.draftId=this.recovered===project&&previous?.draftId ? previous.draftId : crypto.randomUUID();
    this.markCurrent(true);
    if (!project.id || this.recovered===project) this.changed();
    else {
      write(draftKey,null,'sessionStorage');
      this.status('本机已保存');
    }
    this.recovered=null;
  }
  markCurrent(initial=false){
    const id=this.project.id??null;
    write(currentKey,{id},'sessionStorage');
    if (this.canWriteShared(initial)) write(currentKey,id);
  }
  canWriteShared(initial){
    const shared=read(draftKey);
    return shared?.draftId===this.draftId || (initial && (!this.linked || !shared?.document));
  }
  storeDraft(initial=false){
    const draft={...this.snapshot(),draftId:this.draftId};
    write(draftKey,draft,'sessionStorage');
    // Never replace another tab's newer edits from a delayed network callback.
    if (this.canWriteShared(initial)) {
      if (write(draftKey,draft)) write(currentKey,draft.id);
    }
  }
  snapshot(){
    const {title,document,id,version}=this.project;
    return {id:id??null,version,title,document};
  }
  changed(){
    this.serial++;
    this.status('保存中…');
    this.storeDraft(true);
    clearTimeout(this.timer);
    this.timer=setTimeout(()=>this.flush().catch(e=>this.notify(e.message)),400);
  }
  async flush(){
    clearTimeout(this.timer);
    const epoch=this.epoch;
    while (epoch===this.epoch && this.saved!==this.serial) {
      const pending=this.pending??=this.commit(epoch);
      try {await pending;} finally {
        if (this.pending===pending) this.pending=null;
      }
    }
  }
  async commit(epoch){
    while (epoch===this.epoch && this.saved!==this.serial){
      const project=this.project;
      const serial=this.serial;
      const body=this.snapshot();
      try {
        const result=await (body.id?request('projects/'+body.id,body,'PUT'):request('projects',body));
        if (epoch!==this.epoch) return;
        if(typeof result?.id!=='string' || !result.id.trim() ||
           (body.id && result.id!==body.id) ||
           !Number.isSafeInteger(result.version) || result.version!==(body.id?body.version+1:1)){
          throw Error('项目保存回执无效，已保留草稿，请重试');
        }
        project.version=result.version;
        project.id=result.id;
        if (!body.id) this.markCurrent();
        this.saved=serial;
        if (this.serial!==serial) this.storeDraft();
        else {
          for(const scope of ['sessionStorage','localStorage']) {
            if (read(draftKey,scope)?.draftId===this.draftId) write(draftKey,null,scope);
          }
        }
      } catch(e) {
        if (epoch!==this.epoch) return;
        if (body.id && (e.status===409 || e.status===404)){
          project.id=null;
          project.version=undefined;
          project.title=project.title.slice(0,40)+' · 副本';
          this.markCurrent();
          this.storeDraft();
          this.notify('其他窗口已更改项目，当前内容另存为副本');
          continue;
        }
        this.status('保存失败 · 点击重试');
        throw e;
      }
    }
    this.status('本机已保存');
  }
}
