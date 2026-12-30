import {request} from './workspace.js';

export function editReferences(primary,urls=[],assets,apply){
  const dialog=document.createElement('dialog');
  dialog.id='multiRef';
  dialog.setAttribute('aria-labelledby','mrTitle');
  dialog.innerHTML=`
    <header><div><small>P-H3 IMAGE</small><h2 id="mrTitle">多参考图编辑</h2></div><button class="ghost mr-close" aria-label="关闭">×</button></header>
    <p>图 1 来自画布连线。可在提示词中用 &lt;Picture 2&gt; 指定参考图，未标注的图片会自动引用。</p>
    <div class="mr-row"></div>
    <section><strong>项目图片</strong>
      <input type="file" hidden multiple accept="image/png,image/jpeg,image/webp">
      <button class="mr-upload">＋ 导入图片</button>
    </section>
    <div class="mr-grid"></div>
    <footer><small role="status"></small><button class="ghost mr-cancel">取消</button><button class="mr-apply">应用</button></footer>`;
  const find=s=>dialog.querySelector(s);
  const file=find('input'),row=find('.mr-row'),grid=find('.mr-grid'),note=find('[role=status]');
  const library=new Map(assets.filter(a=>a.kind==='image').map(a=>[a.url,a]));
  const selected=urls.map(url=>library.get(url)||{id:url.split('/').pop().split('.')[0],url,kind:'image',name:'参考图'});
  for(const asset of selected)library.set(asset.url,asset);
  const controller=new AbortController();
  let busy=false;
  function action(parent,caption,label,cls,onclick){
    const b=document.createElement('button');
    b.type='button';
    b.textContent=caption;
    b.title=label;
    b.setAttribute('aria-label',label);
    b.className=cls;
    b.disabled=busy;
    b.onclick=()=>{note.textContent='';onclick();render();};
    parent.append(b);
    return b;
  }
  function thumb(parent,asset,lazy=false){
    const img=document.createElement('img');
    img.alt=asset.name||'参考图';
    if(lazy)img.loading='lazy';
    img.src=asset.url;
    parent.prepend(img);
  }
  const has=a=>a.url===primary?.url||selected.some(s=>s.url===a.url);
  function render(){
    row.replaceChildren();
    const full=selected.length===3;
    for(let i=0;i<4;i++){
      const asset=i?selected[i-1]:primary;
      const slot=document.createElement('div');
      row.append(slot);
      if(!asset&&i){
        action(slot,'＋ 图 '+(i+1),'导入补充图','mr-empty',()=>file.click());
        continue;
      }
      const bar=document.createElement('div');
      slot.append(bar);
      if(asset)thumb(slot,asset);
      bar.textContent=i?'图 '+(i+1):asset?'图 1 · 连线主图':'图 1 · 待生成';
      if(i){
        slot.className='mr-extra';
        const move=delta=>selected.splice(i-1+delta,0,...selected.splice(i-1,1));
        if(i>1)action(bar,'←','前移图 '+(i+1),'mr-prev',()=>move(-1));
        if(i<selected.length)action(bar,'→','后移图 '+(i+1),'mr-next',()=>move(1));
        action(bar,'×','移除图 '+(i+1),'mr-remove',()=>selected.splice(i-1,1));
      }
    }
    grid.replaceChildren();
    for(const asset of [...library.values()].reverse()){
      if(has(asset))continue;
      const b=action(grid,'',asset.name||'添加参考图','mr-choice',()=>selected.push(asset));
      b.disabled=full||busy;
      thumb(b,asset,true);
    }
    if(!grid.children.length)grid.textContent='暂无其他图片，可从本机导入';
    find('.mr-upload').disabled=full||busy;
    find('.mr-apply').disabled=busy;
    find('.mr-apply').textContent='应用 · '+(1+selected.length)+' / 4';
  }
  find('.mr-close').onclick=find('.mr-cancel').onclick=()=>dialog.close();
  find('.mr-apply').onclick=()=>{
    try{apply(selected);dialog.close();}catch(err){note.textContent=err.message;}
  };
  find('.mr-upload').onclick=()=>file.click();
  file.onchange=async()=>{
    const files=[...file.files];
    file.value='';
    if(files.length+selected.length>3){note.textContent='最多添加 3 张补充图';return;}
    busy=true;
    render();
    try{
      let skipped=0;
      for(const f of files){
        note.textContent='导入中…';
        const a=await request('assets',f,'POST',{signal:controller.signal});
        if(a.kind!=='image')throw Error('请仅导入图片');
        library.set(a.url,a);
        if(has(a))skipped++;
        else selected.push(a);
      }
      note.textContent=skipped?'已跳过重复图片':'';
    }catch(err){note.textContent=err.message;}
    finally{busy=false;render();}
  };
  dialog.onclose=()=>{controller.abort();dialog.remove();};
  document.body.append(dialog);
  render();
  dialog.showModal();
}
