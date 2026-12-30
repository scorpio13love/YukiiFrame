// All calculations use the same measured units as the collision preview.
// Groups keep their offsets and a collapsed group is just its visible card.
const axes=[
  {key:'x',size:'w',other:'y',span:'h'},
  {key:'y',size:'h',other:'x',span:'w'}
];
function bounds(units){
  const box={};
  for(const {key,size} of axes){
    box[key]=Math.min(...units.map(u=>u[key]));
    box[size]=Math.max(...units.map(u=>u[key]+u[size]))-box[key];
  }
  return box;
}

export function snapMove({units,obstacles},dx,dy,zoom){
  const move={x:dx,y:dy,guides:[]};
  if(!units.length||!obstacles.length)return move;
  const rect=bounds(units);
  const threshold=Math.min(36,6/zoom);
  for(const {key,size,other,span} of axes){
    let best=null;
    for(const target of obstacles){
      const distance=Math.abs(rect[other]+move[other]+rect[span]/2-target[other]-target[span]/2);
      for(const ratio of [0,1,.5]){
        const at=target[key]+target[size]*ratio;
        const shift=at-(rect[key]+move[key]+rect[size]*ratio);
        const delta=Math.abs(shift);
        if(delta>threshold||best&&(delta>best.delta||delta===best.delta&&distance>=best.distance))continue;
        best={at,shift,delta,distance,target};
      }
    }
    if(!best)continue;
    move[key]+=Math.round(best.shift);
    move.guides.push({key,other,span,at:best.at,target:best.target});
  }
  // Apply both adjustments before extending the guide to the opposite edge.
  move.guides=move.guides.map(({key,other,span,at,target})=>({
    axis:key,at,
    from:Math.min(rect[other]+move[other],target[other]),
    to:Math.max(rect[other]+move[other]+rect[span],target[other]+target[span])
  }));
  return move;
}

export const alignments=[
  ['左对齐','left'],['水平居中','center'],['右对齐','right'],
  ['顶对齐','top'],['垂直居中','middle'],['底对齐','bottom'],
  ['水平等间距','across'],['垂直等间距','down']
];

// Change one axis only. Distribution preserves the outer edges if possible,
// otherwise expand from the leading edge to make room for all selected cards.
export function alignUnits(units,mode){
  const positions=new Map();
  const distribute=mode==='across'||mode==='down';
  if(units.length<(distribute?3:2))return positions;
  const {key,size,other}=axes[['top','middle','bottom','down'].includes(mode)?1:0];
  const list=[...units].sort((a,b)=>a[key]-b[key]||a[other]-b[other]);
  const box=bounds(list);
  const available=box[size]-list.reduce((sum,u)=>sum+u[size],0);
  const gap=available<0?24:available/(list.length-1);
  const factor={left:0,top:0,right:1,bottom:1,center:.5,middle:.5}[mode];
  let cursor=box[key];
  for(const unit of list){
    const target=distribute?cursor:box[key]+factor*(box[size]-unit[size]);
    for(const n of unit.members)positions.set(n.id,{[key]:n[key]+Math.round(target-unit[key])});
    cursor+=unit[size]+gap;
  }
  return positions;
}

export function drawSnaps(host,guides,k){
  for(const line of host.children)line.hidden=true;
  for(const {axis,at,from,to} of guides){
    const vertical=axis==='x',line=host.children[vertical?0:1];
    line.hidden=false;
    line.style.left=(vertical?at:from-8/k)+'px';
    line.style.top=(vertical?from-8/k:at)+'px';
    line.style.transform='scale('+(1/k)+')';
    line.style[vertical?'height':'width']=((to-from)*k+16)+'px';
  }
}

export const baseWidth=n=>n.type==='text'?272:n.type==='result'?326:300;
export const maxWidth=760;
export const cardWidth=(n,value=n.cardWidth)=>Number.isFinite(value)
  ?Math.min(maxWidth,Math.max(baseWidth(n),Math.round(value))):baseWidth(n);
