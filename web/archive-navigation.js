const names={added:'新增',removed:'移除',changed:'修改'};

function el(parent,tag,cls,text){
  const node=document.createElement(tag);
  node.className=cls;
  if(text!=null)node.textContent=text;
  parent.append(node);
  return node;
}

// Pack simultaneous edits into lanes. A dense group (e.g. many overlays)
// shouldn't shrink the bars in the rest of the film.
function arrange(spans){
  spans.sort((a,b)=>a.first-b.first||b.end-a.end);
  let group=0,ends=[],until=0;
  function finish(i){
    for(;group<i;group++)spans[group].lanes=ends.length;
    ends=[];
  }
  for(const [i,span] of spans.entries()){
    if(span.first>=until)finish(i);
    const free=ends.findIndex(end=>end<=span.first);
    span.lane=free<0?ends.length:free;
    ends[span.lane]=span.end;
    until=Math.max(until,span.end);
  }
  finish(spans.length);
}

export function mountNavigation({host,cues,seek}){
  const {total,rate,items}=cues;
  const entries=items.filter(item=>item.before||item.after).map(item=>({
    item,first:Math.min(item.before?.first??total,item.after?.first??total)
  }));
  if(!total||!entries.length)return {update(){}};
  let selected=-1;
  const root=el(host,'section','an-nav');
  root.setAttribute('aria-label','剪辑改动范围');
  const head=el(root,'div','an-head');
  el(head,'strong','an-title','剪辑改动范围').title='按剪辑设置和时间位置变化标记区间';
  const count=el(head,'span','an-counter','共 '+entries.length+' 项');
  const label=el(head,'span','an-caption','点选色条查看改动');
  label.setAttribute('role','status');
  function step(cls,sign,name){
    const b=el(head,'button',cls,name);
    b.type='button';
    b.title=b.ariaLabel=name+'改动';
    b.onclick=()=>{
      const start=selected<0&&sign<0?0:selected;
      jump(entries[(start+sign+entries.length)%entries.length]);
    };
  }
  step('an-prev',-1,'上一项');
  step('an-next',1,'下一项');

  const grid=el(root,'div','an-grid');
  el(grid,'span','an-saved','存档');
  el(grid,'span','an-current','当前');
  const tracks=el(grid,'div','an-tracks');
  const cursor=el(tracks,'div','an-cursor');
  cursor.setAttribute('aria-hidden','true');
  const rows=[];
  for(const [side,title] of [['before','存档'],['after','当前']]){
    const row=el(tracks,'div','an-track an-'+side);
    row.setAttribute('role','group');
    row.setAttribute('aria-label',title+'改动');
    const spans=entries.filter(e=>e.item[side]).map(entry=>({...entry.item[side],entry}));
    arrange(spans);
    rows.push(spans);
    for(const [i,span] of spans.entries()){
      const {first,end,lane,lanes,entry}=span,{item}=entry;
      const b=span.button=el(row,'button','an-bar');
      b.type='button';
      b.tabIndex=i?-1:0;
      b.setAttribute('aria-pressed','false');
      b.dataset.section=item.section;
      b.dataset.id=item.id;
      b.dataset.state=item.state;
      const time=frame=>(frame/rate).toFixed(3);
      b.title=b.ariaLabel=title+' · '+names[item.state]+' · '+item.label+
        ' · 第 '+(first+1)+' 至 '+end+' 帧（'+time(first)+' – '+time(end)+' 秒）';
      b.style.left='min(calc(100% - 2px), '+100*first/total+'%)';
      b.style.width=100*(end-first)/total+'%';
      b.style.top=100*lane/lanes+'%';
      b.style.height=100/lanes+'%';
      b.onclick=()=>jump(entry,first);
      // One tab stop per track, including when dozens of cues overlap.
      b.onkeydown=e=>{
        const next={ArrowLeft:i-1,ArrowRight:i+1,Home:0,End:spans.length-1}[e.key];
        if(!Number.isInteger(next)||e.altKey||e.ctrlKey||e.metaKey)return;
        e.preventDefault();
        e.stopPropagation();
        const target=spans[next]?.button;
        if(target){target.focus({preventScroll:true});target.click();}
      };
    }
  }
  function jump(entry,frame=entry.first){
    update(frame,entry.item);
    seek(frame,entry.item);
  }
  function update(frame,item){
    cursor.style.left=100*(frame+.5)/total+'%';
    if(!item)return;
    const index=entries.findIndex(e=>e.item.section===item.section&&e.item.id===item.id);
    if(index<0||selected===index)return;
    selected=index;
    count.textContent=(index+1)+' / '+entries.length;
    const active=entries[index];
    const {state,label:text}=active.item;
    label.dataset.state=state;
    label.textContent=label.title=names[state]+' · '+text;
    for(const row of rows){
      const tab=row.find(span=>span.entry===active)??row[0];
      for(const span of row){
        const on=span.entry===active;
        span.button.tabIndex=span===tab?0:-1;
        span.button.classList.toggle('is-selected',on);
        span.button.setAttribute('aria-pressed',String(on));
      }
    }
  }
  update(0);
  return {update};
}
