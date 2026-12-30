// Compute positions in canvas coordinates. Moving a whole group preserves the
// offsets between members. Selecting that group alone arranges its contents.
const xGap=94,yGap=62;
const vertical=(a,b)=>a.y-b.y||a.x-b.x;
const horizontal=(a,b)=>a.x-b.x||a.y-b.y;

function bounds(items){
  const x=Math.min(...items.map(i=>i.x)),y=Math.min(...items.map(i=>i.y));
  return {x,y,w:Math.max(...items.map(i=>i.x+i.w))-x,h:Math.max(...items.map(i=>i.y+i.h))-y};
}
function unit(members,folded=false){
  const rect=bounds(members);
  if(folded){
    rect.w=286;rect.h=108;
  }else if(members.length>1){
    // Include the group frame and its handle above the nodes.
    rect.x-=24;rect.y-=58;rect.w+=48;rect.h+=80;
  }
  return {...rect,members,parents:new Set(),children:new Set(),level:0};
}

const overlaps=(a,b,gap=0)=>a.x<b.x+b.w+gap&&a.x+a.w+gap>b.x&&
  a.y<b.y+b.h+gap&&a.y+a.h+gap>b.y;

// Find the closest open space on either side of a stack without repeatedly
// walking the stack. A touching edge is valid at exactly the requested gap.
function clearLine(at,intervals){
  let low=at,high=at;
  intervals.sort((a,b)=>a[0]-b[0]);
  for(const [a,b] of intervals)if(a<high&&high<b)high=b;
  intervals.sort((a,b)=>b[1]-a[1]);
  for(const [a,b] of intervals)if(a<low&&low<b)low=a;
  return [high,low];
}

export function freeSpace(rect,obstacles,mode='near',gap=24){
  const {x,y,w,h}=rect;
  const hits=obstacles.filter(o=>overlaps(rect,o,gap));
  if(!hits.length)return [x,y];
  const verticalAt=left=>clearLine(y,obstacles
    .filter(o=>left<o.x+o.w+gap&&left+w+gap>o.x)
    .map(o=>[o.y-h-gap,o.y+o.h+gap]));
  const [below,above]=verticalAt(x);
  // Existing wire and paste operations rely on the lane or the lower edge.
  if(mode==='down')return [x,below];
  const slots=[[x,below],[x,above]];
  if(mode==='near'){
    const [right,left]=clearLine(x,obstacles
      .filter(o=>y<o.y+o.h+gap&&y+h+gap>o.y)
      .map(o=>[o.x-w-gap,o.x+o.w+gap]));
    slots.push([right,y],[left,y]);
    // Also try corners: one neighbor may block the column, a different
    // neighbor the row. Limit the extra probes for dense imported canvases.
    const sides=[...new Set(hits.flatMap(o=>[o.x-w-gap,o.x+o.w+gap]))]
      .sort((a,b)=>Math.abs(a-x)-Math.abs(b-x));
    for(const edge of sides.slice(0,4)){
      if(edge<=left||edge>=right)continue;
      for(const top of verticalAt(edge))slots.push([edge,top]);
    }
  }
  const distance=([left,top])=>(x-left)**2+(y-top)**2;
  return slots.sort((a,b)=>distance(a)-distance(b))[0];
}
function grid(items,mode){
  const count=mode==='column'?1:mode==='row'?items.length:Math.ceil(Math.sqrt(items.length));
  items.sort(mode==='row'?horizontal:vertical);
  const widths=Array(count).fill(0);
  items.forEach((item,i)=>widths[i%count]=Math.max(widths[i%count],item.w));
  let y=0;
  for(let i=0;i<items.length;i+=count){
    const row=items.slice(i,i+count);
    const height=Math.max(...row.map(item=>item.h));
    let x=0;
    row.forEach((item,j)=>{
      item.left=x;
      item.top=y;
      x+=widths[j]+xGap;
    });
    y+=height+yGap;
  }
}
function flow(items,edges){
  const owner=new Map();
  for(const item of items)for(const n of item.members)owner.set(n.id,item);
  for(const edge of edges){
    const from=owner.get(edge.from),to=owner.get(edge.to);
    if(!from||!to||from===to)continue;
    from.children.add(to);
    to.parents.add(from);
  }
  const queue=items.filter(item=>!item.parents.size);
  if(queue.length===items.length)return grid(items,'grid');
  const loose=queue.filter(item=>!item.children.size);
  for(const item of items)item.pending=item.parents.size;
  // Longest-path ranking keeps every dependency to the left of its consumer.
  const layers=[];
  for(let i=0;i<queue.length;i++){
    const item=queue[i];
    if(!item.parents.size&&!item.children.size)continue;
    (layers[item.level]??=[]).push(item);
    for(const next of item.children){
      next.level=Math.max(next.level,item.level+1);
      if(!--next.pending)queue.push(next);
    }
  }
  if(queue.length!==items.length)throw Error('组间连线相互依赖，请先解组或使用网格排列');
  const heights=layers.map(layer=>layer.reduce((h,i)=>h+i.h+yGap,-yGap));
  const height=Math.max(...heights);
  let x=0;
  layers.forEach((layer,index)=>{
    let y=Math.round((height-heights[index])/2);
    // Sort each generation by the center of its upstream cards. Preserve
    // author order for shared parents and use a centered single-child lane.
    for(const item of layer){
      item.anchor=item.parents.size?
        [...item.parents].reduce((sum,p)=>sum+p.top+p.h/2,0)/item.parents.size:item.y;
    }
    layer.sort((a,b)=>a.anchor-b.anchor||vertical(a,b));
    if(index&&layer.length===1){
      y=Math.max(0,Math.min(height-layer[0].h,Math.round(layer[0].anchor-layer[0].h/2)));
    }
    for(const item of layer){
      item.left=x;
      item.top=y;
      y+=item.h+yGap;
    }
    x+=Math.max(...layer.map(i=>i.w))+xGap;
  });
  if(loose.length){
    grid(loose,'grid');
    for(const item of loose)item.top+=height+yGap;
  }
}

// A partially selected group is editable. Its unselected siblings remain
// obstacles, whereas a whole group travels as one rigid rectangle.
export function occupancy(doc,ids,measure,folded=()=>false,editGroup=false){
  const cards=new Map(doc.nodes.map(n=>[n.id,{id:n.id,x:n.x,y:n.y,...measure(n)}]));
  const units=[],obstacles=[],packed=new Set();
  for(const group of doc.groups){
    const all=group.ids.every(id=>ids.has(id));
    const none=group.ids.every(id=>!ids.has(id));
    const compact=folded(group);
    if((!none&&!all)||(editGroup&&all&&!compact&&group.ids.length===ids.size))continue;
    const members=group.ids.map(id=>cards.get(id));
    if(members.some(m=>!m||packed.has(m.id)))throw Error('编组信息有误，无法排列');
    (all?units:obstacles).push(unit(members,compact));
    members.forEach(n=>packed.add(n.id));
  }
  for(const n of cards.values())if(!packed.has(n.id)){
    (ids.has(n.id)?units:obstacles).push(unit([n]));
  }
  return {units,obstacles};
}

export function dragSlot({units,obstacles},dx,dy){
  if(!units.length||!obstacles.length)return;
  const rect=bounds(units);
  rect.x+=dx;rect.y+=dy;
  // Do not displace a sparse selection just because a stationary card fits
  // in the empty space between its members.
  if(!obstacles.some(o=>overlaps(rect,o)&&units.some(n=>
    overlaps({x:n.x+dx,y:n.y+dy,w:n.w,h:n.h},o))))return;
  const [x,y]=freeSpace(rect,obstacles);
  return {x,y,w:rect.w,h:rect.h,dx:x-rect.x,dy:y-rect.y};
}

export function layout(doc,ids,measure,mode='flow',folded){
  const {units,obstacles}=occupancy(doc,ids,measure,folded,true);
  const positions=new Map();
  if(mode==='clear'){
    // Reserve every safe card first. Moving the first overlap into another
    // card's space should never cascade across an otherwise tidy canvas.
    const displaced=[];
    for(const item of units){
      if(obstacles.some(o=>overlaps(item,o)))displaced.push(item);
      else obstacles.push(item);
    }
    for(const item of displaced){
      const [x,y]=freeSpace(item,obstacles);
      for(const n of item.members)positions.set(n.id,{x:n.x+x-item.x,y:n.y+y-item.y});
      obstacles.push({x,y,w:item.w,h:item.h});
    }
    return positions;
  }
  if(units.length<2)return positions;
  if(mode==='flow')flow(units,doc.edges);
  else grid(units,mode);
  const origin=bounds(units);
  origin.w=Math.max(...units.map(i=>i.left+i.w));
  origin.h=Math.max(...units.map(i=>i.top+i.h));
  const [x,top]=freeSpace(origin,obstacles);
  for(const item of units)for(const card of item.members){
    positions.set(card.id,{x:x+item.left+card.x-item.x,y:top+item.top+card.y-item.y});
  }
  return positions;
}
