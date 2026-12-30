import {videoFrames} from './graph.js';

// Compare editor data, never task state, viewport coordinates or export history.
// Construct fields explicitly so saved object key order and runtime-only fields
// cannot turn an unchanged shot into an edit.
const sections={
  nodes:'画布节点',layout:'节点位置',versions:'生成版本',edges:'连线',groups:'编组',
  assets:'项目素材',timeline:'剪辑设置',clips:'画面轨',audio:'音频轨',
  cutaways:'替换镜头',overlays:'画中画',captions:'字幕'
};
const kinds={image:'图片',video:'视频',audio:'音频'};
const fits={cover:'裁剪填充',contain:'完整画面',blur:'模糊补边'};
const transitions={dissolve:'叠化',wipeleft:'向左擦除',wiperight:'向右擦除'};
const ports={text:'提示词',image:'图片',result:'生成结果'};
const tracks=['clips','audio','cutaways','overlays'];
const list=value=>Array.isArray(value)?value:[];
const seconds=t=>Number.isFinite(t)?Number(t.toFixed(6))+' 秒':'—';
const percent=v=>Number((v*100).toFixed(4))+'%';
const yes=v=>v?'是':'否';
const size=v=>String(v).replace(/^(\d+)x(\d+)$/,'$1 × $2');
const clip=(s,n)=>s.length<=n?s:s.slice(0,n-1).replace(/[\ud800-\udbff]$/,'')+'…';
const clean=value=>String(value??'')
  .replace(/(?:[a-z]{1,16}:\/\/|blob:|data:|www\.)[^\s]+/gi,'〔链接〕')
  .replace(/(?:[a-z]:[\\/]|\\\\|(?:^|[\s"'（(：:])(?:\.{0,2}|~)[\\/]|\/(?:outputs|api|assets)\/)[^\n，。]*/gi,'〔路径〕')
  // Scan each token once. Long prompts can contain no whitespace at all.
  .replace(/[^\s，。]+/g,word=>/[\\/]/.test(word)&&/\.[a-z\d]{2,10}\b/i.test(word)?'〔路径〕':word)
  .replace(/\s+/g,' ').trim();

// Include the edited passage even if the first few hundred characters match.
function difference(key,before,after){
  const a=clean(before)||'—',b=clean(after)||'—';
  let i=0;
  while(i<a.length&&a[i]===b[i])i++;
  let start=Math.max(0,i-24);
  if(start&&/[\udc00-\udfff]/.test(a[start]))start--;
  const excerpt=s=>(start?'…':'')+clip(s.slice(start),72);
  return {key,left:excerpt(a),right:excerpt(b)};
}

function summary(row){
  if(!row)return '—';
  return clip(Object.entries(row.fields).filter(([,value])=>value!=null)
    .map(([key,value])=>key+' '+(clip(clean(value),90)||'空'))
    .join(' · '),180);
}

function numbered(){
  const numbers=new Map();
  return id=>{
    if(!numbers.has(id))numbers.set(id,numbers.size+1);
    return numbers.get(id);
  };
}

function motion(n){
  const describeCrop=crop=>crop&&!(crop.x===.5&&crop.y===.5&&crop.zoom===1)?
    '横向 '+percent(crop.x)+'，纵向 '+percent(crop.y)+'，'+crop.zoom+' 倍':'居中';
  const framing=describeCrop(n.image_crop);
  if(n.h3)return {画幅:size(n.video_size??'384x224'),帧率:24,帧数:videoFrames(n),
    段数:n.segments??1,首帧构图:framing,尾帧构图:n.end_image?describeCrop(n.end_image_crop):'无',
    加速:n.turbo?'H3 Turbo':'H3 标准'};
  return {
    画幅:size(n.video_size??'1024x576'),帧率:n.fps??7,段数:n.segments??1,
    运动强度:n.motion_bucket_id??127,首帧扰动:n.noise_aug_strength??.02,
    首帧适配:fits[n.image_fit??'cover'],
    首帧构图:framing
  };
}

function describe(doc,refs){
  const table={};
  for(const key of Object.keys(sections))table[key]=new Map();
  function add(section,id,label,fields){
    table[section].set(id,{label:clip(clean(label),68),fields});
  }
  const nodes=list(doc.nodes),edges=list(doc.edges),assets=new Map();
  const source=new Map(),takes=new Map();
  const node=id=>'节点 '+refs.node(id);
  const media=url=>url?'素材 '+refs.media(url):'无';
  // Track library membership and references separately. Timeline-only inputs
  // and orphaned metadata may not appear in the project's assets array.
  function use(a,where){
    if(!a?.url)return '无';
    if(!assets.has(a.url))assets.set(a.url,{refs:[],stored:false});
    const entry=assets.get(a.url);
    entry.id??=a.assetId??a.id;
    entry.name??=a.name;
    entry.kind??=a.kind;
    if(where)entry.refs.push(where);
    else entry.stored=true;
    return media(a.url);
  }
  function params(p,video){
    const id=p.model??p.model_id;
    const name=refs.names.get(id);
    const model=!id?'未绑定':name||/^[a-f\d-]{16,}$/i.test(id)||/[\\/]/.test(id)?
      (name||'本机模型')+' #'+refs.model(id):id;
    const values={模型:model,步数:p.steps,种子:p.seed};
    if(video)Object.assign(values,motion(p));
    else{
      values.尺寸=size(p.size??(p.width&&p.height?p.width+'x'+p.height:'512x512'));
      values.重绘强度=p.strength??.65;
    }
    if(p.prompt!=null)values.提示词=p.prompt;
    if(p.end_image)values.尾帧=use({url:p.end_image,kind:'image'},'尾帧');
    for(const [i,url] of list(p.extra_images).entries())values['参考图 '+(i+2)]=use({url,kind:'image'},'补充参考图');
    if(p.edit_mask)values.蒙版=use({url:p.edit_mask,kind:'image'},'重绘蒙版');
    return values;
  }
  for(const a of list(doc.assets))use(a);
  for(const e of edges)if(e.port==='result')source.set(e.to,e.from);
  for(const n of nodes){
    if(n.type!=='gen')continue;
    const versions=list(n.versions);
    takes.set(n.id,{versions,byId:new Map(versions.map((v,i)=>[v.id,i]))});
    versions.forEach((v,i)=>{
      const p=v.params??{},video=v.kind==='video'||!!n.video;
      const id=n.id+':'+v.id;
      const label=node(n.id)+' · 第 '+(i+1)+' 版';
      const ref=node(n.id)+' 版本 #'+refs.take(v.id);
      add('versions',id,label,{
        版次:i+1,类型:video?'视频':'图片',名称:v.name,输出:use(v,ref),
        ...params(p,video),参考图:p.url?use({url:p.url,kind:'image'},ref+' 输入'):'无'
      });
    });
  }
  for(const n of nodes){
    const number=node(n.id);
    let type,fields;
    if(n.type==='text'){
      type='提示词';fields={提示词:n.prompt??''};
    }else if(n.type==='gen'){
      type=n.video?'视频生成':'图片生成';
      fields={类型:type,...params(n,n.video)};
    }else if(n.type==='asset'){
      const a=n.asset,frame=n.frameSource,comp=frame?.composition;
      type=(kinds[a?.kind]??'素材')+'引用';
      fields={类型:kinds[a?.kind],名称:a?.name,引用:use(a,number)};
      if(a?.id)fields.素材编号=refs.asset(a.id);
      if(comp){
        fields.成片取帧='第 '+(comp.index+1)+' 帧 · '+comp.fps+' fps · '+comp.width+' × '+comp.height;
        fields.合成图层=[comp.cutaways&&'替换镜头',comp.overlays&&'画中画',comp.captions&&'字幕']
          .filter(Boolean).join('、')||'主画面';
      }else if(frame){
        fields.原片取帧=seconds(frame.time);
        const range=frame.selection;
        if(Number.isSafeInteger(range?.first)&&Number.isSafeInteger(range.last))
          fields.原片选段='第 '+(range.first+1)+'–'+(range.last+1)+' 帧';
        if(frame.assetId)fields.取帧来源='原片 '+refs.asset(frame.assetId);
      }
    }else if(n.type==='result'){
      const owner=takes.get(source.get(n.id));
      const pinned=owner?.byId.get(n.pinned);
      const i=pinned??(owner?.versions.length??0)-1;
      const take=owner?.versions[i];
      type='生成结果';
      fields={选择:n.pinned==null?'跟随最新':pinned==null?'锁定版本已缺失 #'+refs.take(n.pinned):
        '锁定第 '+(pinned+1)+' 版 · #'+refs.take(n.pinned),
        当前版本:take?'第 '+(i+1)+' 版 '+(take.name??''):'无',引用:use(take,number)};
    }else continue;
    const label=type+' · '+number;
    add('nodes',n.id,label,fields);
    add('layout',n.id,label,{横坐标:n.x,纵坐标:n.y});
  }
  for(const e of edges){
    add('edges',e.id??e.to+':'+e.port,ports[e.port]+'连线 · '+node(e.to),
      {来源:node(e.from),目标:node(e.to),端口:ports[e.port]});
  }
  for(const g of list(doc.groups)){
    add('groups',g.id,'编组 · '+g.name,{组名:g.name,成员:list(g.ids).map(node).sort().join('、')});
  }

  const t=doc.timeline;
  if(t){
    const fps=t.fps??24,range=t.workArea;
    add('timeline','format','成片规格',{尺寸:(t.width??1280)+' × '+(t.height??720),帧率:fps+' fps',主轨静音:yes(t.mainMuted)});
    list(t.videoTracks).forEach((lane,i)=>add('timeline','lane'+i,'V'+(i+2)+' 视频轨',{
      名称:lane.name||'',锁定:yes(lane.locked),隐藏:yes(lane.hidden),静音:yes(lane.muted!==false)
    }));
    if(range)add('timeline','workArea','工作区间',{
      帧范围:'第 '+(range.first+1)+' 至 '+range.end+' 帧',时长:seconds((range.end-range.first)/fps)
    });
    if(t.captionsHidden||list(t.captions).length)
      add('timeline','captionsHidden','字幕显示',{显示:yes(!t.captionsHidden)});
    for(const c of list(t.captions)){
      add('captions',c.id,'字幕 · '+seconds(c.start),{
        内容:c.text,开始:seconds(c.start),结束:seconds(c.end),
        位置:({top:'顶部',middle:'居中',bottom:'底部'})[c.position??'bottom'],
        样式:({plain:'简洁',box:'底框',gold:'金色'})[c.style??'plain']
      });
    }
    for(const track of tracks){
      let end=0;
      list(t[track]).forEach((c,i)=>{
        const at=track==='clips'?end-(c.transition?.duration??0):c.at??0;
        end=at+c.duration;
        const id=c.id??'slot-'+i;
        const label=sections[track]+' '+(i+1)+' · '+(c.name||kinds[c.kind]);
        const fields={};
        if(track==='overlays')fields.层级='从底向上第 '+((c.track??i)+1)+' 层';
        if(track==='clips'||track==='audio')fields.顺序=i+1;
        if(track==='clips'&&c.editGroup){
          let first=i,last=i;
          while(first>0&&t.clips[first-1].editGroup===c.editGroup)first--;
          while(last+1<t.clips.length&&t.clips[last+1].editGroup===c.editGroup)last++;
          if(first!==last)fields.组合='第 '+(first+1)+' 至 '+(last+1)+' 段';
        }
        Object.assign(fields,{名称:c.name,类型:kinds[c.kind],位置:seconds(at),时长:seconds(c.duration),
          引用:use({url:c.url,kind:c.kind,assetId:c.assetId,name:c.name},sections[track]+' '+refs[track](id))});
        if(c.originNodeId)fields.来源=node(c.originNodeId);
        if(c.assetId)fields.素材编号=refs.asset(c.assetId);
        if(c.kind!=='image'){
          fields.源入点=seconds(c.start??0);
          if(c.sourceDuration!=null)fields.源时长=seconds(c.sourceDuration);
          fields.速度=(c.speed??1)+' 倍';
        }
        if(track==='audio'||(track==='clips'&&c.kind==='video')){
          fields.音量=percent(c.volume??1);
          fields.静音=yes(c.muted);
        }
        if(c.kind!=='audio'&&track!=='overlays')fields.适配=fits[c.fit??(track==='cutaways'?'cover':'contain')];
        if(track==='overlays')Object.assign(fields,{
          横向:percent(c.x),纵向:percent(c.y),缩放:percent(c.scale),不透明度:percent(c.opacity)
        });
        if(track==='cutaways')fields.启用=yes(!c.disabled);
        if(c.transition)fields.转场=transitions[c.transition.type]+' '+seconds(c.transition.duration);
        if(c.camera)fields.构图=list(c.camera).map(k=>
          percent(k.t)+' 处（'+percent(k.x)+'，'+percent(k.y)+'，'+k.zoom+' 倍）'+
          (Array.isArray(k.ease)?' 曲线 '+k.ease.map(percent).join(' / '):'')).join('、');
        fields.淡入=seconds(c.fadeIn??0);
        fields.淡出=seconds(c.fadeOut??0);
        add(track,id,label,fields);
      });
    }
  }
  for(const url of Object.keys(doc.assetInfo??{}))if(!assets.has(url))assets.set(url,{refs:[],stored:false});
  for(const [url,a] of assets){
    const info=doc.assetInfo?.[url]??{};
    // A relinked clip may retain its original assetId while another clip
    // still points to the old file. Do not overwrite the existing row.
    let id=a.id??refs.ids.get(url);
    if(!id||table.assets.has(id))id='media-'+refs.media(url);
    const label=(kinds[a.kind]??'素材')+' · '+(info.name||a.name||media(url));
    add('assets',id,label,{类型:kinds[a.kind],名称:a.name,别名:info.name??'',标签:list(info.tags).slice().sort().join('、'),
      收藏:yes(info.favorite),评分:info.rating||0,媒体:media(url),已入库:yes(a.stored),引用:a.refs.sort().join('、')||'无'});
  }
  return table;
}

export function compareArchive(saved,current){
  const refs={node:numbered(),media:numbered(),asset:numbered(),model:numbered(),take:numbered(),
    ids:new Map(),names:new Map()};
  for(const lane of tracks){
    const index=refs[lane]=numbered();
    for(const clip of list(current?.timeline?.[lane]))index(clip.id);
  }
  // Keep archive numbering in sync with the branch and asset tabs. Append
  // current-only nodes after it, while preferring current local model names.
  for(const n of list(saved?.nodes))refs.node(n.id);
  for(const doc of [current,saved]){
    for(const n of list(doc?.nodes)){
      refs.node(n.id);
      if(n.modelName&&n.model&&!refs.names.has(n.model))refs.names.set(n.model,n.modelName);
    }
    for(const a of list(doc?.assets))if(a.id)refs.ids.set(a.url,a.id);
  }
  const a=describe(saved??{},refs),b=describe(current??{},refs);
  const result={sections:[],counts:{added:0,removed:0,changed:0,same:0}};
  for(const [id,label] of Object.entries(sections)){
    const rows=[];
    for(const key of new Set([...a[id].keys(),...b[id].keys()])){
      const left=a[id].get(key),right=b[id].get(key);
      if(id==='layout'&&(!left||!right))continue;
      const changes=[];
      if(left&&right){
        for(const field of new Set([...Object.keys(left.fields),...Object.keys(right.fields)])){
          const x=left.fields[field],y=right.fields[field];
          if(x!==y)changes.push(difference(field,x,y));
        }
      }
      const state=!left?'added':!right?'removed':changes.length?'changed':'same';
      const safeId=/^[\p{L}\d_.:-]{1,160}$/u.test(key)?String(key):'~'+id+'-'+rows.length;
      const row={id:safeId,label:(right??left).label,state,before:summary(left),after:summary(right)};
      if(changes.length){
        // A take can lose its canvas link without changing a single frame.
        // Keep those edits in the list but out of the picture navigator.
        if(tracks.includes(id)&&changes.every(c=>['来源','素材编号','名称','静音','音量'].includes(c.key)))
          row.pictureUnchanged=true;
        row.details=changes.map(c=>c.left===c.right?c.key+'已更改':c.key+' '+c.left+' → '+c.right);
        // Make differences visible even with the detail panel collapsed.
        if(row.before===row.after){
          row.before=clip(changes.map(c=>c.key+' '+c.left).join(' · '),180);
          row.after=clip(changes.map(c=>c.key+' '+c.right).join(' · '),180);
        }
      }
      rows.push(row);
      result.counts[state]++;
    }
    if(rows.length)result.sections.push({id,label,rows});
  }
  return result;
}
