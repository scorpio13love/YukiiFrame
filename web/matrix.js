import {addNode,connect,source,validateH3,uid} from './graph.js';

const sizes=['512x512','768x512','512x768','768x768'];
const variables=/\{\{\s*([\p{L}\p{N}_-]{1,24})\s*\}\}/gu;
const maxRows=24;
const namesOf=s=>[...new Set(Array.from(s.matchAll(variables),m=>m[1]))];
const hasPrompt=n=>!n.video||n.h3;

function numbers(text,name,max,min=1,tick=1){
  const parts=text.trim().split(/[,，、\s]+/);
  const values=parts.map(Number);
  if(parts.some((s,i)=>!/^\d*\.?\d+$/.test(s)||values[i]<min||values[i]>max||
    Math.abs(values[i]/tick-Math.round(values[i]/tick))>1e-7)){
    throw Error(name+'需要 '+min+'–'+max+' 之间的'+(tick===1?'整数':'数，间隔 '+tick));
  }
  return [...new Set(values)];
}

// Check product size before expanding. Repeated placeholders share an axis.
export function expandMatrix(n,kind,image,form){
  const template=hasPrompt(n)?form.prompt.trim():'';
  if(hasPrompt(n)&&!template)throw Error('请填写提示词');
  if(/\{\{|\}\}/.test(template.replace(variables,'')))throw Error('变量请写成 {{名称}}，名称最多 24 个字');
  const names=namesOf(template);
  if(names.length>6)throw Error('最多使用 6 个提示词变量');
  const values=names.map(name=>{
    const list=(form.values.get(name)||'').split(/[|｜\n]/).map(s=>s.trim());
    if(list.includes(''))throw Error('请补全「'+name+'」的可选值');
    return [...new Set(list)];
  });
  const fixed=kind==='P-H3'||(n.h3&&n.turbo);
  const params={
    seed:numbers(form.seed,'种子',2147483647,0),
    steps:fixed?[8]:numbers(form.steps,'步数',n.h3?40:50)
  };
  if(!n.video){
    params.size=sizes.filter(s=>form.sizes.includes(s));
    if(!params.size.length)throw Error('请至少选择一种画幅');
    if(image&&kind!=='P-H3')params.strength=numbers(form.strength,'重绘强度',1,.1,.05);
  }else if(!n.h3){
    if(!image)throw Error('请先为图生视频节点连接首帧');
    params.motion_bucket_id=numbers(form.motion,'运动强度',255);
  }
  const axes=[...values,...Object.values(params)];
  if(axes.reduce((total,axis)=>total*axis.length,1)>maxRows)
    throw Error('组合超过 '+maxRows+' 个，请减少选项后再试');
  const combinations=axes.reduce((rows,axis)=>rows.flatMap(row=>axis.map(v=>[...row,v])),[[]]);
  const rows=[],seen=new Set();
  for(const c of combinations){
    const row=Object.fromEntries(Object.keys(params).map((key,i)=>[key,c[names.length+i]]));
    if(row.strength&&['SD','SDXL'].includes(kind)&&row.strength*row.steps<1)
      throw Error('重绘强度 × 推理步数至少为 1，请调整 '+row.strength+' × '+row.steps+' 这一组合');
    if(hasPrompt(n)){
      row.prompt=template.replace(variables,(_,name)=>c[names.indexOf(name)]);
      if(row.prompt.length>2000)throw Error('展开后的提示词超过 2000 字');
      if(n.h3)validateH3({...n,...row});
    }
    const key=JSON.stringify(row);
    if(!seen.has(key)){seen.add(key);rows.push(row);}
  }
  return rows;
}

// Stage everything before mutating the project. The new branches have independent
// prompts and results, while image inputs follow the original reference.
export function matrixBranches(doc,n,rows,measure,place){
  const image=source(doc,n,'image');
  const wired=!n.video||!!(n.h3&&source(doc,n,'text'));
  if(!rows.length||rows.length>maxRows||!doc.nodes.includes(n))throw Error('请重新选择实验组合');
  if(doc.nodes.length+rows.length*(wired?3:2)>4096||doc.groups.length>=2048||
    doc.edges.length+rows.length*(1+Number(wired)+Number(!!image))>8192)
    throw Error('实验超出项目容量，请减少组合');
  const stage={nodes:image?[image]:[],edges:[]};
  const columns=Math.ceil(Math.sqrt(rows.length/2));
  const offset=wired?355:0, output=offset+Math.max(measure.w,320)+85;
  const width=output+448, height=Math.max(measure.h,n.h3?960:n.video?740:530)+78;
  const [x,y]=place(n.x-24,n.y+measure.h+88,width*columns,height*Math.ceil(rows.length/columns)+80);
  const settings={...n};
  for(const key of ['id','x','y','versions','shotFamily'])delete settings[key];
  rows.forEach(({prompt,...params},i)=>{
    const left=x+24+(i%columns)*width,top=y+58+Math.floor(i/columns)*height;
    const copy=addNode(stage,'gen',left+offset,top,{...structuredClone(settings),...params,...(n.h3?{prompt}:{})});
    if(wired)connect(stage,addNode(stage,'text',left,top,{prompt}),copy);
    if(image)connect(stage,image,copy);
    connect(stage,copy,addNode(stage,'result',left+output,top));
  });
  const nodes=stage.nodes.slice(image?1:0);
  const group={id:uid(),name:'参数实验 · '+rows.length+' 组',ids:nodes.map(item=>item.id)};
  return {nodes,edges:stage.edges,group};
}

export function openMatrix(n,model,prompt,image,apply){
  if(document.querySelector('dialog[open]'))return;
  const box=document.createElement('dialog');
  box.id='matrix';
  box.setAttribute('aria-labelledby','mx-title');
  box.innerHTML=`
    <div class="mx-head"><strong id="mx-title">参数实验</strong><span></span>
      <button class="mx-close" aria-label="关闭">×</button></div>
    <div class="mx-body">
      <div class="mx-settings">
        <section class="mx-text">
          <div class="mx-row"><strong>提示词模板</strong><button class="mx-insert">＋ 插入变量</button></div>
          <textarea id="mx-prompt" aria-label="提示词模板" maxlength="2000" spellcheck="false" placeholder="例如，{{光线}} 下的海岸"></textarea>
          <small>用 {{名称}} 标记变化部分。多个值用 | 分隔。</small>
          <div class="mx-vars"></div>
        </section>
        <section>
          <strong>参数组合</strong><small>多个数值用逗号分隔，重复值自动合并。</small>
          <div class="mx-fields">
            <label>随机种子<input id="mx-seed" maxlength="300"></label>
            <label>推理步数<input id="mx-steps" maxlength="100"></label>
            <label>重绘强度<input id="mx-strength" maxlength="120"></label>
            <label>运动强度<input id="mx-motion" maxlength="120"></label>
          </div>
          <div class="mx-sizes" role="group" aria-label="画面尺寸"></div>
        </section>
      </div>
      <div class="mx-preview">
        <div class="mx-row"><strong>预览组合</strong><span aria-live="polite"></span><button class="mx-all">全不选</button></div>
        <div class="mx-items"></div>
      </div>
    </div>
    <div class="mx-foot"><span role="status"></span><button class="mx-apply">添加到画布</button></div>`;
  document.body.append(box);
  const q=s=>box.querySelector(s);
  const input=name=>q('#mx-'+name);
  const chosen=q('.mx-apply'),status=q('.mx-foot span'),all=q('.mx-all');
  function el(parent,tag,text){
    const node=document.createElement(tag);
    if(text!=null)node.textContent=text;
    parent.append(node);
    return node;
  }
  q('.mx-head span').textContent=model.name;
  q('.mx-text').hidden=!hasPrompt(n);
  const text=input('prompt'),keys=new Map(),sized=q('.mx-sizes');
  text.value=prompt;
  input('seed').value=n.seed+', '+(n.seed===2147483647?n.seed-1:n.seed+1);
  input('steps').disabled=model.kind==='P-H3'||!!(n.h3&&n.turbo);
  input('steps').value=input('steps').disabled?'8 · 固定':n.steps;
  input('strength').parentElement.hidden=!!n.video||!image||model.kind==='P-H3';
  input('strength').value=n.strength;
  input('motion').parentElement.hidden=!n.video||!!n.h3;
  input('motion').value=n.motion_bucket_id??127;
  sized.hidden=!!n.video;
  const dimensions=sizes.map(s=>{
    const b=el(sized,'button',s.replace('x',' × '));
    b.setAttribute('aria-pressed',String(s===n.size));
    b.onclick=()=>{b.setAttribute('aria-pressed',String(b.getAttribute('aria-pressed')!=='true'));render();};
    return b;
  });
  function fields(){
    const area=q('.mx-vars');
    area.replaceChildren();
    const names=namesOf(text.value);
    q('.mx-insert').disabled=names.length>=6;
    for(const key of names.slice(0,6)){
      if(!keys.has(key)){
        const field=document.createElement('input');
        field.placeholder='例如，晨光 | 夕阳';field.maxLength=2000;
        keys.set(key,field);
      }
      el(area,'label',key).append(keys.get(key));
    }
  }
  q('.mx-insert').onclick=()=>{
    let i=1;
    while(keys.has('变量'+i))i++;
    const key='变量'+i,selected=text.value.slice(text.selectionStart,text.selectionEnd);
    const token='{{'+key+'}}';
    text.setRangeText(token,text.selectionStart,text.selectionEnd,'end');
    fields();
    const field=keys.get(key);
    if(field){field.value=selected;field.focus();}
    render();
  };
  let rows=[],boxes=[];
  const picked=()=>rows.filter((r,i)=>boxes[i].checked);
  function sync(){
    const count=picked().length;
    q('.mx-preview span').textContent=count+' / '+rows.length;
    all.hidden=!rows.length;
    all.textContent=count===rows.length?'全不选':'全选';
    chosen.disabled=!count;
    chosen.textContent=count?'添加 '+count+' 组到画布':'添加到画布';
    status.textContent=count?'仅创建分支，点击「运行选区」后再生成。':'请勾选要添加的组合';
  }
  function render(){
    const list=q('.mx-items');
    list.replaceChildren();
    list.scrollTop=0;
    rows=[];boxes=[];
    try{
      rows=expandMatrix(n,model.kind,image,{prompt:text.value,
        values:new Map([...keys].map(([k,f])=>[k,f.value])),
        seed:input('seed').value,steps:input('steps').value,
        motion:input('motion').value,strength:input('strength').value,
        sizes:sizes.filter((_,i)=>dimensions[i].getAttribute('aria-pressed')==='true')});
    }catch(error){
      sync();
      status.textContent='最多预览 '+maxRows+' 个组合';
      el(list,'p',error.message);return;
    }
    rows.forEach((row,index)=>{
      const item=el(list,'label');
      const check=el(item,'input');check.type='checkbox';check.checked=true;
      boxes.push(check);
      el(item,'b',String(index+1).padStart(2,'0'));
      const body=el(item,'div');
      el(body,'strong',['Seed '+row.seed,row.steps+' 步',row.size?.replace('x',' × '),
        row.strength?'重绘 '+row.strength:'',row.motion_bucket_id?'运动 '+row.motion_bucket_id:'']
        .filter(Boolean).join(' · '));
      if(row.prompt)el(body,'span',row.prompt);
    });
    sync();
  }
  q('.mx-settings').oninput=e=>{if(e.target===text)fields();render();};
  q('.mx-items').onchange=sync;
  all.onclick=()=>{
    const on=picked().length!==rows.length;
    for(const b of boxes)b.checked=on;
    sync();
  };
  chosen.onclick=()=>{
    try{apply(picked());box.close();}
    catch(error){status.textContent=error.message;}
  };
  q('.mx-close').onclick=()=>box.close();
  box.onclose=()=>box.remove();
  fields();render();
  box.showModal();
  (hasPrompt(n)?text:input('seed')).focus({preventScroll:true});
}
