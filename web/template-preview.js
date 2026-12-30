import {videoFrames,videoOptions,videoSize} from './graph.js';
import {promptSlot} from './template-graph.js';

const labels={text:'提示词',image:'图片槽',gen:'图片生成',video:'视频生成',result:'结果'};
const short={text:'文本',image:'图片',gen:'生图',video:'视频',result:'结果'};
const icons={
  text:'M3 6V3H17V6M10 3V17M7 17H13',
  image:'M2 3H18V17H2ZM2 14L7 9L11 13L14 10L18 14M13 6H14V7H13Z',
  gen:'M9 2Q10 9 17 10Q10 11 9 18Q8 11 1 10Q8 9 9 2ZM16 1V6M13.5 3.5H18.5',
  video:'M2 4H13V16H2ZM13 9L18 6V14L13 11',
  result:'M2 3H15V14H2ZM6 17H18V7M6 9L8.5 11.5L12 7'
};
const number=index=>String(index+1).padStart(2,'0');
const kind=node=>node.video?'video':node.type;

function add(parent,tag,cls,text){
  const el=document.createElement(tag);
  if(cls)el.className=cls;
  if(text!=null)el.textContent=text;
  parent.append(el);
  return el;
}

function svg(parent,tag,attributes,text){
  const el=document.createElementNS('http://www.w3.org/2000/svg',tag);
  for(const [key,value] of Object.entries(attributes))el.setAttribute(key,value);
  if(text!=null)el.textContent=text;
  parent.append(el);
  return el;
}

// Project the original card centres, compressing tall layouts to keep the
// overview compact. Small cards retain their number instead of clipping text.
function diagram(parent,{nodes,edges,groups}){
  const box=add(parent,'div','tp-diagram');
  const chart=svg(box,'svg',{class:'tp-graph',role:'img',
    'aria-label':nodes.length+' 个节点，'+edges.length+' 条连线，'+groups.length+' 个编组'});
  const centres=nodes.map(node=>({
    x:node.x+({text:136,result:163}[node.type]||150),
    y:node.y+({text:140,image:161,result:192}[node.type]||205)
  }));
  const xs=centres.map(n=>n.x),ys=centres.map(n=>n.y);
  const left=Math.min(...xs),top=Math.min(...ys);
  const dx=Math.max(...xs)-left,dy=Math.max(...ys)-top;
  let previousWidth;
  function draw(){
    const width=box.clientWidth||540;
    if(!nodes.length||previousWidth===width)return;
    previousWidth=width;
    const height=Math.round(116+Math.min(48,dy*.11));
    const sx=Math.min(.54,(width-48)/(dx+268)),sy=Math.min(.42,(height-54)/(dy+120));
    const w=Math.max(5,Math.min(138,268*sx)),h=Math.max(5,120*sy);
    const points=centres.map(p=>({
      x:width/2+(p.x-left-dx/2)*sx,y:height/2+(p.y-top-dy/2)*sy+(groups.length?7:0)
    }));
    chart.setAttribute('viewBox',[0,0,width,height].join(' '));
    chart.replaceChildren();
    for(const group of groups){
      const members=group.ids.map(i=>points[i]);
      if(!members.length)continue;
      const x=members.map(p=>p.x),y=members.map(p=>p.y);
      const l=Math.min(...x)-w/2-9,t=Math.min(...y)-h/2-20;
      const span=Math.max(...x)-Math.min(...x)+w+18;
      const frame=svg(chart,'g',{class:'tp-group'});
      svg(frame,'title',{},group.name);
      svg(frame,'rect',{x:l,y:t,width:span,height:Math.max(...y)-Math.min(...y)+h+29,rx:8});
      const length=Math.floor((span-16)/11),name=Array.from(group.name);
      if(length>1)svg(frame,'text',{x:l+7,y:t+14},
        name.length>length?name.slice(0,length-1).join('')+'…':group.name);
    }
    for(const {from,to,port} of edges){
      const a=points[from],b=points[to],x=a.x+w/2,y=b.x-w/2;
      const bend=Math.min(48,Math.max(6,Math.abs(y-x)*.54));
      svg(chart,'path',{class:'tp-edge','data-kind':port==='image'?'result':kind(nodes[from]),
        d:'M'+x+' '+a.y+' C'+(x+bend)+' '+a.y+' '+(y-bend)+' '+b.y+' '+y+' '+b.y});
    }
    points.forEach(({x,y},i)=>{
      const type=kind(nodes[i]),id=number(i);
      const g=svg(chart,'g',{class:'tp-node','data-index':i,'data-kind':type,
        transform:'translate('+x+' '+y+')'});
      svg(g,'title',{},id+' · '+labels[type]);
      svg(g,'rect',{x:-w/2,y:-h/2,width:w,height:h,rx:Math.min(8,w/5,h/5)});
      if(w>=108&&h>=31){
        svg(g,'path',{transform:'translate('+(-w/2+10)+' -10)',d:icons[type]});
        svg(g,'text',{x:-w/2+37,y:4},labels[type]);
        svg(g,'text',{class:'tp-index',x:w/2-8,y:4,'text-anchor':'end'},id);
      }else if(w>=24&&h>=14){
        svg(g,'text',{'text-anchor':'middle',y:4},w>=61?id+' '+short[type]:id);
      }
    });
  }
  draw();
  const observer=new ResizeObserver(draw);
  observer.observe(box);
  return observer;
}

function settings(parent,nodes){
  const area=add(parent,'div','tp-generators');
  let count=0,more;
  nodes.forEach((node,index)=>{
    if(node.type!=='gen')return;
    if(++count===3){
      more=add(area,'details','tp-more');
      const total=nodes.filter(n=>n.type==='gen').length;
      add(more,'summary',null,'另有 '+(total-2)+' 个生成器');
    }
    const row=add(more||area,'div','tp-generator');
    row.dataset.kind=kind(node);
    add(row,'strong',null,number(index)+' '+labels[kind(node)]);
    const options=node.video?videoOptions({...node,end_image_crop:undefined}):null;
    const info=options?[videoSize(node).join(' × '),videoFrames(node)+' 帧',
      options.fps+' fps']:[node.size.replace('x',' × ')];
    info.push(node.steps+' 步','种子 '+node.seed);
    if(options?.h3){
      info.push(options.turbo?'H3 Turbo':'H3','立体声');
      if(options.segments)info.push(options.segments+' 段');
      if(options.image_crop)info.push('自定裁剪');
      if(node.end_image_crop)info.push('尾帧自定取景');
    }
    else if(options){
      if(options.segments)info.push(options.segments+' 段');
      info.push('运动 '+options.motion_bucket_id,'噪声 '+options.noise_aug_strength,
        options.image_fit==='contain'?'首帧完整':options.image_crop?'自定裁剪':'居中填充');
    }else info.push('强度 '+node.strength);
    add(row,'span',null,info.join(' · '));
  });
}

export function preview(host,template,{mode,images=[],upload,notify,onChange,initial}){
  const editable=mode==='insert';
  const saved=editable?initial:null;
  const {nodes}=template;
  const prompts=nodes.filter((n,index)=>promptSlot(template,index)).map((n,i)=>saved?.prompts[i]??n.prompt);
  const required=nodes.filter(n=>n.type==='image').length;
  const choices=new Map();
  if(editable)for(const asset of images){
    if(asset.kind==='image'&&asset.url&&!choices.has(asset.url))choices.set(asset.url,asset);
  }
  const first=choices.values().next().value??null;
  const bound=Array.from({length:required},(_,i)=>{
    const previous=saved?.images[i];
    // A deliberately unfilled slot must stay empty when another slot's
    // upload becomes an option. Only a fresh slot gets the first image.
    return previous===undefined?first:choices.get(previous?.url)??null;
  });
  const menus=[],invalid=new Set();
  let disposed=false,pending=0;
  const root=add(host,'div','tp-preview');
  const observer=diagram(root,template);
  const summary=add(root,'div','tp-summary');
  add(summary,'span',null,nodes.length+' 个节点');
  add(summary,'span',null,prompts.length+' 条提示词').dataset.kind='text';
  add(summary,'span',null,required+' 个图片槽').dataset.kind='image';
  if(template.groups.length)add(summary,'span',null,template.groups.length+' 个编组');
  settings(root,nodes);
  const status=add(root,'div','tp-status');
  status.setAttribute('role','status');
  if(!editable&&template.groups.length){
    const groups=add(root,'div','tp-groups');
    add(groups,'strong',null,'编组名称');
    for(const group of template.groups)add(groups,'div','tp-group-name',group.name).dir='auto';
  }

  function refresh(changed=true){
    const missing=bound.filter(a=>!a).length;
    let message='';
    if(!editable){
      if(prompts.some(Boolean))message='模板包含完整提示词，请核对是否含有私人信息。';
      else if(prompts.length)message='提示词为空，插入时可以填写。';
      if(required)message+='图片槽不含原图，插入时需要选择图片。';
    }else if(pending)message='正在上传 '+pending+' 张图片，请稍候…';
    else if(invalid.size)message='请将每条提示词控制在 2000 个字符以内。';
    else if(missing)message='还需为 '+missing+' 个图片槽选择图片。';
    else if(required)message='已绑定 '+required+' 个图片槽，可重复使用同一张图片。';
    status.hidden=!message;
    status.classList.toggle('tp-missing',!!(editable&&(invalid.size||missing)&&!pending));
    if(status.textContent!==message)status.textContent=message;
    if(changed)onChange?.();
  }

  function promptField(row,index,position){
    const label=add(row,editable?'label':'div','tp-label');
    const heading=add(label,'span','tp-line');
    add(heading,'strong',null,number(index)+(nodes[index].h3?' H3 视频提示词':' 提示词'));
    const count=add(heading,'small');
    const showCount=()=>{
      const length=Array.from(prompts[position]).length;
      if(length>2000)invalid.add(position);
      else invalid.delete(position);
      count.textContent=length+(editable?' / 2000':' 字符');
    };
    showCount();
    if(!editable){
      const value=add(row,'div','tp-prompt-text',prompts[position]||'（空）');
      value.dir='auto';
      return;
    }
    const input=add(label,'textarea','tp-prompt');
    // The template limit counts Unicode code points. HTML counts UTF-16 units.
    input.maxLength=4000;
    input.value=prompts[position];
    input.setAttribute('aria-invalid',String(invalid.has(position)));
    input.placeholder='可留空，插入画布后继续填写';
    input.spellcheck=false;
    input.oninput=()=>{
      prompts[position]=input.value;
      showCount();
      input.setAttribute('aria-invalid',String(invalid.has(position)));
      refresh();
    };
  }

  function option(menu,asset){
    menu.add(new Option(asset.name||'图片 '+(menu.options.length+1),asset.url));
  }

  function imageField(row,index,position){
    const tail=template.edges.some(e=>e.from===index&&e.port==='end_image');
    const ref=template.edges.find(e=>e.from===index&&/^ref[234]$/.test(e.port));
    const heading=number(index)+(tail?' 尾帧图片槽':ref?' P-H3 参考图 '+ref.port.at(-1):' 图片槽');
    const area=add(row,'div','tp-picker');
    const tile=add(area,'div','tp-tile');
    const placeholder=add(tile,'span',null,'待选');
    const image=add(tile,'img','tp-thumb');
    image.loading='lazy';
    image.alt='';
    image.onerror=()=>{image.hidden=true;placeholder.textContent='无预览';};
    const label=add(area,'label','tp-label');
    add(label,'strong',null,heading);
    const menu=add(label,'select','tp-image');
    menus.push({menu,row});
    if(!bound[position]){
      const empty=new Option('请选择图片','',true,true);
      empty.disabled=true;
      menu.add(empty);
      menu.disabled=!choices.size;
    }
    for(const asset of choices.values())option(menu,asset);
    function select(asset){
      bound[position]=asset;
      menu.value=asset?.url||'';
      placeholder.textContent=asset?'':'待选';
      image.hidden=!asset;
      if(asset)image.src=asset.url;
    }
    select(bound[position]);
    menu.onchange=()=>{
      select(choices.get(menu.value)??null);
      refresh();
    };
    if(!upload)return;
    const button=add(area,'button','tp-upload','本机上传');
    button.type='button';
    button.setAttribute('aria-label',heading+' · 本机上传');
    const input=add(area,'input','tp-file');
    input.type='file';
    input.hidden=true;
    input.accept='image/jpeg,image/png,image/gif,image/webp';
    button.onclick=()=>input.click();
    function busy(value){
      pending+=value?1:-1;
      row.setAttribute('aria-busy',String(value));
      button.disabled=input.disabled=value;
      menu.disabled=value||!choices.size;
      button.textContent=value?'上传中…':'本机上传';
      refresh();
    }
    input.onchange=async()=>{
      const file=input.files[0];
      input.value='';
      if(!file||disposed||input.disabled)return;
      busy(true);
      try{
        const asset=await upload(file);
        if(disposed)return;
        if(!asset?.url||asset.kind!=='image')throw Error('请选择可用的图片文件');
        if(!choices.has(asset.url)){
          choices.set(asset.url,asset);
          for(const other of menus){
            option(other.menu,asset);
            other.menu.disabled=other.row.getAttribute('aria-busy')==='true';
          }
        }
        select(choices.get(asset.url));
      }catch(error){
        if(!disposed)notify?.(error?.message||'上传图片失败，请重试');
      }finally{
        if(!disposed)busy(false);
      }
    };
  }

  let text=0,image=0;
  nodes.forEach((node,index)=>{
    if(!promptSlot(template,index)&&!(editable&&node.type==='image'))return;
    const row=add(root,'div','tp-slot');
    row.dataset.index=index;
    row.dataset.kind=node.type;
    if(node.type==='text'||node.h3)promptField(row,index,text++);
    else imageField(row,index,image++);
  });
  refresh(false);
  return {
    read:()=>({images:bound.slice(),prompts:prompts.slice()}),
    ready:()=>!disposed&&!pending&&(!editable||!invalid.size&&bound.every(Boolean)),
    dispose(){
      disposed=true;
      observer.disconnect();
      root.remove();
    }
  };
}
