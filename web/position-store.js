// Navigation data stays outside the project, its undo stack and its bundles.
// Per-tab cursors win on reload. A new window can use the last shared cursor.
globalThis.YukiiPositionStore=host=>{
  'use strict';
  host??=globalThis;
  const project=id=>typeof id==='string'&&/^[a-f0-9]{32}$/.test(id);
  const root='yukiiframe.positions.v1.';
  const recent=root+'recent';
  const listKey=id=>root+id+'.bookmarks';
  const autoKey=id=>root+id+'.automatic';
  const storageError=()=>Error('无法写入浏览器存储，请检查可用空间和站点权限');
  function read(scope,key){
    try{return JSON.parse(host[scope].getItem(key));}catch{return null;}
  }
  function write(scope,key,value){
    try{
      host[scope].setItem(key,JSON.stringify(value));
      return true;
    }catch{return false;}
  }
  function preference(id){
    const setting=read('localStorage',autoKey(id));
    return {enabled:setting?.enabled!==false,revision:setting?.revision??''};
  }
  function history(scope){
    const rows=read(scope,recent);
    return Array.isArray(rows)?rows.filter(r=>project(r?.id)):[];
  }
  function save(id,position){
    if(!project(id))return false;
    const {enabled,revision}=preference(id);
    if(!enabled&&position)return false;
    let saved=false;
    for(const scope of ['sessionStorage','localStorage']){
      const rows=history(scope).filter(r=>r.id!==id);
      if(position)rows.unshift({id,revision,position});
      if(write(scope,recent,rows.slice(0,80)))saved=true;
    }
    return saved;
  }
  function resume(id){
    if(!project(id))return null;
    const {enabled,revision}=preference(id);
    if(!enabled)return null;
    for(const scope of ['sessionStorage','localStorage']){
      const match=history(scope).find(r=>r.id===id&&r.revision===revision);
      if(match?.position)return match.position;
    }
    return null;
  }
  function toggle(id,enabled){
    if(!project(id)||typeof enabled!=='boolean')throw Error('请先保存项目');
    // Older tabs can retain session data after removal in another tab.
    // A new revision makes those cached values ineligible even after re-enable.
    if(!write('localStorage',autoKey(id),{enabled,revision:host.crypto.randomUUID()}))throw storageError();
    if(!enabled)save(id,null);
    return enabled;
  }

  function entries(id,strict=false){
    if(!project(id))return [];
    try{
      const raw=host.localStorage.getItem(listKey(id));
      if(raw==null)return [];
      const items=JSON.parse(raw);
      if(Array.isArray(items)&&items.length<=32&&items.every(item=>item&&
        typeof item.id==='string'&&typeof item.name==='string'&&item.name.length<=40&&
        Number.isInteger(item.position?.frame)&&Number.isInteger(item.position?.fps)))return items;
    }catch{/* Browser storage can be disabled or unavailable. */}
    if(strict)throw Error('无法读取本机书签，请检查浏览器存储');
    return [];
  }
  function change(id,edit){
    if(!project(id))throw Error('请先保存项目');
    // Always use the latest saved list, never a stale copy from an open dialog.
    const items=entries(id,true);
    edit(items);
    if(!write('localStorage',listKey(id),items))throw storageError();
    return items;
  }
  function nameOf(name,frame){
    const label=String(name||'').trim()||'第 '+(frame+1)+' 帧';
    if(label.length>40)throw Error('书签名称最多 40 个字符');
    return label;
  }
  function find(items,key){
    const index=items.findIndex(item=>item.id===key);
    if(index<0)throw Error('该书签已移除，请重新打开剪辑位置');
    return index;
  }
  const absolute=position=>position.frame;
  function uniqueName(items,key,name,position,resolve){
    const frame=resolve(position);
    const label=nameOf(name,frame);
    if(items.some(item=>item.id!==key&&item.name===label&&resolve(item.position)===frame))
      throw Error('这一帧已有同名书签');
    return label;
  }
  function add(id,name,position,resolve=absolute){
    return change(id,items=>{
      if(items.length>=32)throw Error('每个项目最多保存 32 个书签，请先移除不用的书签');
      name=uniqueName(items,null,name,position,resolve);
      items.push({id:host.crypto.randomUUID(),name,position});
    });
  }
  function rename(id,key,name,resolve=absolute){
    return change(id,items=>{
      const item=items[find(items,key)];
      item.name=uniqueName(items,key,name,item.position,resolve);
    });
  }
  function remove(id,key){
    return change(id,items=>items.splice(find(items,key),1));
  }
  return {save,resume,automatic:id=>preference(id).enabled,toggle,entries,add,rename,remove,
    affects:(id,key)=>project(id)&&(key===null||key===listKey(id))};
};
