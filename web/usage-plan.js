// A single library item may have different canvas sources, version IDs and
// clip names. Only its media kind and immutable URL identify all its uses.
globalThis.YukiiUsagePlan=(()=>{
  'use strict';
  const tracks={clips:'画面轨',overlays:'画中画',cutaways:'替换镜头',audio:'音频轨'};
  const kinds=['image','video','audio'];
  const text=v=>typeof v==='string'&&!!v.trim();
  const round=value=>Math.round(value*1e6)/1e6;
  const valid=(n,min,max)=>Number.isFinite(n)&&n>=min&&n<=max;
  const label=(track,index)=>tracks[track]+'第 '+(index+1)+' 个片段';

  function list(sequence,asset){
    if(!sequence||!text(asset?.url)||!kinds.includes(asset.kind))return [];
    const fps=sequence.fps??24;
    if(!Number.isInteger(fps)||!valid(fps,1,60))throw Error('时间线帧率无效');
    for(const track of Object.keys(tracks)){
      const items=sequence[track]??[];
      if(!Array.isArray(items)||items.some(c=>!c||typeof c!=='object'))
        throw Error(tracks[track]+'的片段数据无效');
    }
    const {spans,frames}=globalThis.YukiiTransitions.measure(sequence.clips??[],fps);
    if(!Number.isInteger(frames)||frames<0)throw Error('请检查画面轨时长和转场');
    const ceil=t=>Math.ceil(t*fps-1e-9);
    const uses=[];
    for(const track of Object.keys(tracks)){
      const items=sequence[track]??[];
      items.forEach((c,index)=>{
        if(c.kind!==asset.kind||c.url!==asset.url)return;
        const {id,kind,duration,start=0,speed=1}=c;
        const at=track==='clips'?round(spans[index].start):c.at??0;
        const shot=track==='cutaways',layer=track==='overlays';
        if((kind==='audio')!==(track==='audio')||!valid(start,0,86400)||!valid(at,0,600)||
           !valid(duration,shot?1/60-1e-9:.05,600)||!valid(speed,.25,4)||
           ((shot||layer)&&at+duration>600+1e-6)||((shot||layer)&&kind==='image'&&start)||
           ((kind==='image'||layer)&&Object.hasOwn(c,'speed'))){
          throw Error(label(track,index)+'的类型、时间或速度无效');
        }
        let first,end;
        if(track==='clips'){
          ({first,endFrame:end}=spans[index]);
        }else if(shot){
          ({first,end}=globalThis.YukiiReplace.bounds(c,fps,items));
        }else{
          // The renderer samples overlays at frame starts. Sound can also
          // be audible during a partial first frame.
          first=layer?ceil(at):Math.floor(at*fps+1e-9);
          end=ceil(at+duration);
        }
        // Keep the complete edit even beyond the picture tail. A later
        // extension or re-enabling the shot must not expose missing media.
        const required=kind==='image'?0:Math.max(shot?0:.05,round(start+duration*speed));
        uses.push({key:track+':'+index,track,index,id,name:c.name||asset.name||kind,
          first,end,at,duration,start,speed,required,disabled:!!c.disabled||!!(layer&&sequence.videoTracks?.[c.track]?.hidden),
          muted:!!c.muted||kind==='video'&&(track==='clips'&&!!sequence.mainMuted||layer&&sequence.videoTracks?.[c.track]?.muted!==false),
          outside:first>=frames});
      });
    }
    return uses.sort((a,b)=>a.at-b.at);
  }

  function validateMedia(asset,candidate){
    if(!text(asset?.url)||!kinds.includes(asset.kind))throw Error('请先选择原素材');
    if(candidate?.kind!==asset.kind)throw Error('请选择与原素材类型相同的素材');
    const {url,kind,id,name,originNodeId}=candidate;
    if(url===asset.url)throw Error('请选择一份不同的素材');
    if(!text(url))throw Error('替换素材的地址无效');
    if(/^\/(?:outputs\/)?exports\//.test(url))throw Error('请先将导出成片放到画布，再从素材库选择');
    if(url.endsWith('.input.png'))throw Error('生成输入副本不能直接替换，请先将图片导入素材库');
    const output=/^\/outputs\/[a-f0-9]{32}\.(png|mp4)$/.exec(url);
    if(!/^\/api\/assets\/[a-f0-9]{64}$/.test(url)&&
       (!output||kind!==(output[1]==='png'?'image':'video')))
      throw Error('请选择类型匹配的本机素材或生成结果');
    if((name!=null&&typeof name!=='string')||[id,originNodeId].some(v=>v!=null&&v!==''&&!text(v)))
      throw Error('替换素材的名称或编号无效');
  }

  function replace(sequence,asset,keys,candidate,seconds){
    if(!Array.isArray(keys)&&!(keys instanceof Set))throw Error('请选择要替换的片段');
    const selected=new Set(keys);
    if(!selected.size)throw Error('请至少选择一个片段');
    if(Array.isArray(keys)&&keys.length!==selected.size)throw Error('所选片段不能重复');
    validateMedia(asset,candidate);
    const uses=list(sequence,asset).filter(row=>selected.has(row.key));
    if(uses.length!==selected.size)throw Error('时间线引用已变化，请重新选择要替换的片段');
    const timed=asset.kind!=='image';
    const source=timed&&valid(seconds,0,1e9)?round(seconds):0;
    if(timed&&source<=0)throw Error('无法获取有效的替换素材时长，请检查本机文件');
    for(const {track,index,required} of uses){
      if(source<required)
        throw Error(label(track,index)+'需要到 '+required+' 秒，替换素材只有 '+source+' 秒');
    }

    const next={...sequence};
    for(const {track,index} of uses){
      if(next[track]===sequence[track])next[track]=sequence[track].slice();
      const clip=structuredClone(sequence[track][index]);
      clip.url=candidate.url;
      clip.name=candidate.name||candidate.kind;
      if(candidate.id)clip.assetId=candidate.id;
      else delete clip.assetId;
      if(candidate.originNodeId)clip.originNodeId=candidate.originNodeId;
      else delete clip.originNodeId;
      if(timed)clip.sourceDuration=source;
      else delete clip.sourceDuration;
      next[track][index]=clip;
    }
    return next;
  }

  return {list,replace};
})();
