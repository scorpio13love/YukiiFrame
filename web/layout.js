// Compute positions in canvas coordinates. Moving a whole group preserves the
// offsets between members. Selecting that group alone arranges its contents.
const xGap=94,yGap=62;
const vertical=(a,b)=>a.y-b.y||a.x-b.x;
const horizontal=(a,b)=>a.x-b.x||a.y-b.y;

function bounds(items){
  const x=Math.min(...items.map(i=>i.x)),y=Math.min(...items.map(i=>i.y));
  return {x,y,w:Math.max(...items.map(i=>i.x+i.w))-x,h:Math.max(...items.map(i=>i.y+i.h))-y};
}
function unit(members){
  const rect=bounds(members);
  if(members.length>1){
    // Include the group frame and its handle above the nodes.
    rect.x-=24;rect.y-=58;rect.w+=48;rect.h+=80;
  }
  return {...rect,members,parents:new Set(),children:new Set(),level:0};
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
  // Longest-path ranking keeps every dependency to the left of its consumer.
  const layers=[];
  for(let i=0;i<queue.length;i++){
    const item=queue[i];
    (layers[item.level]??=[]).push(item);
    for(const next of item.children){
      next.level=Math.max(next.level,item.level+1);
      next.parents.delete(item);
      if(!next.parents.size)queue.push(next);
    }
  }
  if(queue.length!==items.length)throw Error('组间连线相互依赖，请先解组或使用网格排列');
  const heights=layers.map(layer=>layer.reduce((h,i)=>h+i.h+yGap,-yGap));
  const height=Math.max(...heights);
  let x=0;
  layers.forEach((layer,index)=>{
    let y=Math.round((height-heights[index])/2);
    for(const item of layer.sort(vertical)){
      item.left=x;
      item.top=y;
      y+=item.h+yGap;
    }
    x+=Math.max(...layer.map(i=>i.w))+xGap;
  });
}

export function layout(doc,ids,measure,mode='flow'){
  const cards=new Map(doc.nodes.map(n=>[n.id,{id:n.id,x:n.x,y:n.y,...measure(n)}]));
  const units=[],obstacles=[],packed=new Set();
  for(const group of doc.groups){
    const all=group.ids.every(id=>ids.has(id));
    const none=group.ids.every(id=>!ids.has(id));
    if((!none&&!all)||(all&&group.ids.length===ids.size))continue;
    const members=group.ids.map(id=>cards.get(id));
    if(members.some(m=>!m||packed.has(m.id)))throw Error('编组信息有误，无法排列');
    (all?units:obstacles).push(unit(members));
    members.forEach(n=>packed.add(n.id));
  }
  for(const n of cards.values())if(!packed.has(n.id)){
    (ids.has(n.id)?units:obstacles).push(unit([n]));
  }
  const positions=new Map();
  if(units.length<2)return positions;
  if(mode==='flow')flow(units,doc.edges);
  else grid(units,mode);
  const {x,y}=bounds(units);
  // Slide the entire selection together to clear stationary neighbors. A
  // single sweep suffices because the new top only moves downwards.
  const width=Math.max(...units.map(i=>i.left+i.w));
  const height=Math.max(...units.map(i=>i.top+i.h));
  let top=y;
  for(const obstacle of obstacles.sort(vertical)){
    if(obstacle.y>=top+height+24)break;
    if(x+width+24>obstacle.x&&x<obstacle.x+obstacle.w+24)
      top=Math.max(top,obstacle.y+obstacle.h+24);
  }
  for(const item of units)for(const card of item.members){
    positions.set(card.id,{x:x+item.left+card.x-item.x,y:top+item.top+card.y-item.y});
  }
  return positions;
}
