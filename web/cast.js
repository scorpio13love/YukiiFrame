import {request} from './workspace.js';

const categories={actor:'角色',scene:'场景',style:'风格',prop:'道具'};
const mediaURL=key=>'/api/assets/'+key;
const isAsset=url=>/^\/api\/assets\/[a-f0-9]{64}$/.test(url);
const isOutput=url=>/^\/outputs\/[a-f0-9]{32}\.png$/.test(url);
const endpoint=item=>'cast/'+item.id+'?version='+item.version;

function el(root,tag,css,text){
  const n=document.createElement(tag);
  n.className=css;
  if(text!=null)n.textContent=text;
  root.append(n);
  return n;
}
function button(root,label,run,css=''){
  const b=el(root,'button',css,label);
  b.type='button';b.onclick=run;
  return b;
}
function picture(root,url,title){
  const img=el(root,'img','');
  img.alt=title;img.loading='lazy';img.decoding='async';img.src=url;
}

// Fetch generated images through the normal published-output route. Keeping
// the content-addressed file allows later reuse after a project is moved.
async function persist(source,signal){
  if(isAsset(source.url))return source.url.split('/').pop();
  let file=source.file;
  if(!file&&isOutput(source.url)){
    const response=await fetch(source.url,{signal});
    if(!response.ok)throw Error('原图不可用，请重新选择');
    file=new File([await response.blob()],'reference.png',{type:'image/png'});
  }
  if(!file)throw Error('请选择一张本机图片');
  const asset=await request('assets',file,'POST',{signal});
  if(asset.kind!=='image'||!isAsset(asset.url))throw Error('请选择图片文件');
  return asset.id;
}

export function openCast({assets,initial,use}){
  if(document.querySelector('dialog[open]'))return;
  const dialog=el(document.body,'dialog','cast');
  dialog.id='cast';dialog.setAttribute('aria-labelledby','castTitle');
  dialog.innerHTML=`
    <header><div><small>本机共享 · 跨项目复用</small><h2 id="castTitle">创作参考库</h2></div>
      <button aria-label="关闭" class="cast-close">×</button></header>
    <div class="cast-tools">
      <nav aria-label="参考分类"></nav><input type="search" aria-label="搜索参考" placeholder="搜索名称或提示词">
      <button class="cast-go cast-add">＋ 新建参考</button>
    </div>
    <div class="cast-body"></div>
    <footer><small role="status"></small></footer>`;
  const get=s=>dialog.querySelector(s),tools=get('.cast-tools'),search=get('input'),
    body=get('.cast-body'),status=get('[role=status]'),close=get('.cast-close');
  const controller=new AbortController(),{signal}=controller;
  const sources=assets.filter(a=>a.kind==='image'&&(isAsset(a.url)||isOutput(a.url)));
  let items=[],category='',preview='',editing=false,busy=false;
  function release(){
    if(preview)URL.revokeObjectURL(preview);
    preview='';
  }
  function report(error){
    if(!signal.aborted)status.textContent=error.message;
  }
  function title(text){
    get('#castTitle').textContent=text;
    body.replaceChildren();body.scrollTop=0;
    status.textContent='';
  }
  function browse(){
    editing=false;release();
    tools.hidden=false;
    title('创作参考库');
    const q=search.value.toLowerCase().trim();
    const visible=items.filter(t=>(!category||t.category===category)&&
      [t.name,t.prompt,categories[t.category]].join(' ').toLowerCase().includes(q));
    for(const b of get('nav').children)b.setAttribute('aria-pressed',String(b.dataset.kind===category));
    status.textContent=visible.length+' / '+items.length+' 条 · 用作参考会新建分支，保留原图与提示词，不自动运行';
    if(!visible.length){
      const empty=el(body,'div','cast-empty');
      el(empty,'strong','',items.length?'没有匹配的参考':'为下一个镜头留一张参考图');
      el(empty,'p','',items.length?'试试其他分类或搜索词':'从项目或本机挑选图片，为角色、场景、风格和道具记录提示词。');
      return;
    }
    const grid=el(body,'div','cast-grid');
    for(const t of visible){
      const card=el(grid,'article','cast-card');
      const thumb=button(card,'',()=>edit(t),'cast-thumb');
      thumb.setAttribute('aria-label','编辑 '+t.name);
      if(t.available)picture(thumb,mediaURL(t.image),t.name);
      else el(thumb,'span','','原图缺失 · 点击替换');
      el(thumb,'b','',categories[t.category]);
      const row=el(card,'div','cast-line');
      el(row,'strong','',t.name).title=t.name;
      button(row,'编辑',()=>edit(t),'cast-edit');
      el(card,'p','',t.prompt||'未填写提示词').title=t.prompt;
      const actions=el(card,'div','cast-actions');
      const insert=branch=>{
        try{use({id:t.image,url:mediaURL(t.image),name:t.name,kind:'image'},branch,t.prompt);dialog.close();}
        catch(e){report(e);}
      };
      button(actions,'放到画布',()=>insert(false),'cast-put').disabled=!t.available;
      button(actions,'用作参考',()=>insert(true),'cast-go cast-use').disabled=!t.available;
    }
  }
  function edit(item,asset){
    editing=true;tools.hidden=true;title(item?'编辑参考':'新建参考');
    const form=el(body,'form','cast-form');
    form.innerHTML=`
      <div class="cast-pick">
        <div class="cast-preview"></div>
        <input type="file" hidden accept="image/png,image/jpeg,image/webp,image/gif">
        <button type="button" class="cast-upload">从本机选图</button>
      </div>
      <div class="cast-fields">
        <label>分类<select></select></label>
        <label>名称<input type="text" required maxlength="64" placeholder="例如 灯塔守望者"></label>
        <label>提示词<textarea maxlength="2000" placeholder="外貌、服装、光照或画风，创建参考分支时带入"></textarea></label>
        <strong>从本项目选图</strong><div class="cast-choices"></div>
      </div>
      <div class="cast-buttons">
        <button type="button" class="cast-remove">移除</button>
        <button type="button" class="cast-back">取消</button>
        <button class="cast-go cast-save" type="submit">保存参考</button>
      </div>`;
    const name=get('input[type=text]'),kind=get('select'),prompt=get('textarea'),
      file=get('input[type=file]'),choices=get('.cast-choices'),remove=get('.cast-remove');
    for(const [k,label] of Object.entries(categories))kind.add(new Option(label,k));
    name.value=item?.name??asset?.name?.slice(0,64)??'';
    kind.value=item?.category||category||'actor';
    prompt.value=item?.prompt??asset?.params?.prompt?.slice(0,2000)??'';
    let selected;
    function choose(source){
      selected=source;
      const holder=get('.cast-preview');
      holder.replaceChildren();
      if(source)picture(holder,source.url,'参考图');
      else el(holder,'span','',item?'请替换缺失的图片':'请选择参考图');
      for(const b of choices.children)b.setAttribute('aria-pressed',String(source?.url===b.dataset.url));
      get('.cast-save').disabled=!source;
    }
    for(const a of sources){
      const b=button(choices,'',()=>{release();choose(a);});
      b.dataset.url=a.url;
      picture(b,a.url,a.name||'项目图片');
    }
    if(!sources.length)el(choices,'small','','项目暂无图片，可从本机选图');
    choose(item?(item.available?{url:mediaURL(item.image)}:null):asset||sources[0]);
    status.textContent='图片和描述保存在本机参考库。只有放到画布的内容会随项目导出。';
    get('.cast-upload').onclick=()=>file.click();
    file.onchange=()=>{
      const selectedFile=file.files[0];file.value='';
      if(!selectedFile)return;
      if(!/^image\/(png|jpeg|webp|gif)$/.test(selectedFile.type))return report(Error('请选择 JPG、PNG、GIF 或 WebP 图片'));
      release();preview=URL.createObjectURL(selectedFile);
      choose({url:preview,file:selectedFile});
    };
    async function save(deleting){
      if(busy)return;
      busy=true;form.inert=true;close.disabled=true;
      status.textContent=deleting?'移除中…':'保存中…';
      try{
        if(deleting){
          await request(endpoint(item),undefined,'DELETE',{signal});
          items=items.filter(t=>t.id!==item.id);
        }else{
          const image=await persist(selected,signal);
          const updated=await request(item?endpoint(item):'cast',
            {category:kind.value,name:name.value.trim(),prompt:prompt.value,image},item?'PUT':'POST',{signal});
          items=[updated,...items.filter(t=>t.id!==updated.id)];
          if(category)category=updated.category;
          search.value='';
        }
        browse();search.focus();
      }catch(e){report(e);}
      finally{busy=false;form.inert=false;close.disabled=false;}
    }
    form.onsubmit=e=>{
      e.preventDefault();
      if(!name.value.trim())return report(Error('请填写参考名称'));
      save(false);
    };
    get('.cast-back').onclick=browse;
    remove.hidden=!item;
    remove.onclick=()=>{
      if(remove.dataset.confirm)return save(true);
      remove.dataset.confirm='true';remove.textContent='确认移除';
      status.textContent='仅移除这条参考，项目和原图不变。';
    };
    name.focus();
  }
  for(const [k,label] of Object.entries({'':'全部',...categories}))
    button(get('nav'),label,()=>{category=k;browse();}).dataset.kind=k;
  get('.cast-add').onclick=()=>edit();
  close.onclick=()=>dialog.close();
  search.oninput=browse;
  dialog.oncancel=e=>{
    if(busy||editing)e.preventDefault();
    if(!busy&&editing)browse();
  };
  dialog.onclose=()=>{controller.abort();release();dialog.remove();};
  tools.hidden=true;status.textContent='读取中…';dialog.showModal();
  request('cast',undefined,'GET',{signal}).then(data=>{
    if(!dialog.open)return;
    items=data.items;
    if(initial)edit(null,initial);
    else{browse();search.focus();}
  }).catch(report);
}
