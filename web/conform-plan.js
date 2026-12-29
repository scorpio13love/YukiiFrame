// Follow the recorded canvas node. Identical media bytes do not imply a
// shared version history, especially after importing a project bundle.
globalThis.YukiiConformPlan=(()=>{
  'use strict';
  const tracks={clips:'画面轨',overlays:'画中画',cutaways:'替换镜头',audio:'音频轨'};
  const text=v=>typeof v==='string'&&!!v.trim();
  const round=v=>Math.round(v*1e6)/1e6;
  const local=(url,kind)=>text(url)&&(
    /^\/api\/assets\/[a-f0-9]{64}$/.test(url)||
    (kind==='video'&&/^\/outputs\/[a-f0-9]{32}\.mp4$/.test(url))||
    (kind==='image'&&/^\/outputs\/[a-f0-9]{32}\.png$/.test(url)));
  const matches=(from,asset)=>asset?.kind===from.kind&&asset.url===from.url&&
    (from.id==null||from.id===asset.id);
  const context=Symbol('conform review');

  function source(clip,current,history,targetNodeId){
    const {assetId:id,url,kind,name}=clip;
    const from={id,url:local(url,kind)?url:'',name:name||kind,kind};
    let issue='',to=null;
    if(!current)issue='画布来源缺失，已保留原片段';
    else if(!['image','video','audio'].includes(current.kind)||current.kind!==kind)
      issue='画布素材类型与片段不同';
    else if(!local(current.url,current.kind))issue='画布素材地址无效，请使用本机素材或生成结果';
    else if(!text(current.id)||(current.name!=null&&typeof current.name!=='string'))
      issue='画布素材编号或名称无效';
    else if(!from.url)issue='原片段的素材地址无效';
    else if(!text(clip.id)||!text(clip.originNodeId)||(id!=null&&!text(id)))issue='原片段的引用编号无效';
    else if(!targetNodeId&&matches(from,current))return null;
    if(current&&local(current.url,current.kind)&&['image','video','audio'].includes(current.kind))
      to={id:current.id,url:current.url,name:current.name||current.kind,kind:current.kind};
    const rewired=!issue&&history.filter(item=>matches(from,item)).length!==1;
    const change={from,to,issue,rewired};
    // A fork can still be displaying the exact same locked take. Rebinding
    // its origin alone changes which canvas node subsequent syncs follow.
    if(targetNodeId){
      change.targetNodeId=targetNodeId;
      change.sameTake=!issue&&id===current.id&&matches(from,current);
    }
    return change;
  }

  function list(sequence,resolve,takes,targets){
    if(!sequence)return [];
    let mapping=null;
    if(targets!=null){
      mapping=typeof targets==='function'?targets():null;
      if(!(mapping instanceof Map))throw Error('镜头组来源映射无效');
      for(const [from,to] of mapping){
        if(!text(from)||!text(to)||from===to)throw Error('镜头组来源映射无效');
      }
    }
    const rows=[],sources=new Map(),times=new Map();
    const plan={sequence,resolve,takes,targets};
    for(const track of Object.keys(tracks)){
      const items=sequence[track]??[];
      if(!Array.isArray(items))throw Error(tracks[track]+'片段无效');
      items.forEach((clip,index)=>{
        const originNodeId=clip?.originNodeId;
        if(!originNodeId||(mapping&&!mapping.has(originNodeId)))return;
        const targetNodeId=mapping?.get(originNodeId);
        const nodeId=targetNodeId??originNodeId;
        if(!sources.has(nodeId)){
          const current=resolve(nodeId);
          const history=current?takes?.(nodeId):null;
          sources.set(nodeId,{current,history:Array.isArray(history)?history:[]});
        }
        const {current,history}=sources.get(nodeId);
        const change=source(clip,current,history,targetNodeId);
        if(!change)return;
        const key=track+':'+index;
        // Reuse the same frame rounding, overlap and source duration rules
        // as library replacement. Only the timing is shared by URL here.
        if(!times.has(key)){
          let seq=sequence,asset=clip;
          if(!text(clip.url)){
            asset={...clip,url:'missing'};
            seq={...sequence,[track]:items.map((c,i)=>i===index?asset:c)};
          }
          for(const use of globalThis.YukiiUsagePlan.list(seq,asset))times.set(use.key,use);
        }
        if(!times.has(key))throw Error(tracks[track]+'片段类型无效');
        const {name,...timing}=times.get(key);
        const row={...timing,originNodeId,...change};
        // A preview or commit can follow an asynchronous media probe. Bind
        // the review to this edit, without serializing callbacks into rows.
        Object.defineProperty(row,context,{value:{plan,clip,stamp:JSON.stringify(clip)}});
        rows.push(row);
      });
    }
    return rows.sort((a,b)=>a.at-b.at);
  }

  function apply(sequence,rows,keys,seconds){
    if(!Array.isArray(rows)||(!Array.isArray(keys)&&!(keys instanceof Set)))
      throw Error('请选择要同步的片段');
    const selected=new Set(keys);
    if(!selected.size)throw Error('请至少选择一个片段');
    if(Array.isArray(keys)&&selected.size!==keys.length)throw Error('所选片段不能重复');
    const stale=()=>{throw Error('时间线引用或画布版本已变化，请重新检查');};
    const chosen=rows.filter(row=>selected.has(row?.key));
    if(new Set(chosen.map(row=>row.key)).size!==chosen.length)throw Error('片段引用重复');
    if(chosen.length!==selected.size)stale();
    const plan=chosen[0]?.[context]?.plan;
    if(!plan||plan.sequence!==sequence)stale();
    const live=new Map(list(sequence,plan.resolve,plan.takes,plan.targets).map(row=>[row.key,row]));
    const next={...sequence};
    for(const row of chosen){
      const meta=row[context],current=live.get(row.key);
      if(meta?.plan!==plan||!current||meta.clip!==current[context].clip||
         meta.stamp!==current[context].stamp||JSON.stringify(row)!==JSON.stringify(current))stale();
      const {track,index,to,issue,required}=current;
      const label=tracks[track]+'第 '+(index+1)+' 个片段';
      if(issue)throw Error(label+'：'+issue);
      const clip=structuredClone(meta.clip);
      if(to.kind==='image'){
        if(!current.sameTake)delete clip.sourceDuration;
      }
      else{
        const measured=seconds instanceof Map?seconds.get(to.url):null;
        if(!Number.isFinite(measured)||measured<=0||measured>1e9)
          throw Error(label+'无法获取新版素材时长');
        const duration=round(measured);
        if(duration<required)throw Error(label+'需要到 '+required+' 秒，新版素材只有 '+duration+' 秒');
        if(!current.sameTake)clip.sourceDuration=duration;
      }
      // A source-only switch must also retain the editor's clip label
      // and the original probe metadata, including missing fields.
      if(!current.sameTake)Object.assign(clip,{assetId:to.id,url:to.url,name:to.name});
      if(current.targetNodeId)clip.originNodeId=current.targetNodeId;
      if(next[track]===sequence[track])next[track]=sequence[track].slice();
      next[track][index]=clip;
    }
    return next;
  }

  return {list,apply};
})();
