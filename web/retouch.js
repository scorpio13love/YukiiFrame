import {request} from './workspace.js';

const canvas=(width,height)=>Object.assign(document.createElement('canvas'),{width,height});
async function upload(surface,name){
  const blob=await new Promise(resolve=>surface.toBlob(resolve,'image/png'));
  if(!blob)throw Error('图片编码失败，请缩小尺寸');
  return request('assets',new File([blob],name+'.png',{type:blob.type}));
}

export async function retouch({asset,apply,models=[],model,maskUrl,prompt=''}){
  if(document.querySelector('dialog[open]'))return;
  const dialog=document.createElement('dialog');
  dialog.id='retouch';
  dialog.setAttribute('aria-label','图片工坊');
  dialog.innerHTML=`
    <header><strong>图片工坊</strong><span class="rt-dim"></span><button class="rt-close" aria-label="关闭">×</button></header>
    <main><div class="rt-stage"><canvas></canvas></div>
      <aside>
        <nav><button data-mode="paint">局部重绘</button><button data-mode="extend">扩图</button><button data-mode="crop">裁剪缩放</button></nav>
        <label>输出尺寸<select class="rt-size">
          <option value="512x512">方形 · 512 × 512</option><option value="768x512">横图 · 768 × 512</option>
          <option value="512x768">竖图 · 512 × 768</option><option value="768x768">方形 · 768 × 768</option>
        </select></label>
        <div class="rt-crop">
          <label>取景缩放<input class="rt-zoom" type="range" min="1" max="4" step=".01" value="1"></label>
          <label>水平位置<input class="rt-x" type="range" min="0" max="100"></label>
          <label>垂直位置<input class="rt-y" type="range" min="0" max="100"></label>
          <p>在预览区拖动图片调整构图。原尺寸和 2 倍缩放保持原图比例，放大使用浏览器插值。</p>
        </div>
        <div class="rt-extend">
          <label>原图占比 <output></output><input class="rt-fill" type="range" min="35" max="100" value="76"></label>
          <p>拖动原图确定位置。镜像延伸边缘，为模型提供底色。</p>
        </div>
        <div class="rt-ai">
          <section><button class="rt-brush">画笔</button><button class="rt-erase">橡皮</button><button class="rt-undo">撤销</button><button class="rt-reset">重置</button></section>
          <label>笔刷直径 <output></output><input class="rt-radius" type="range" min="4" max="190" value="56"></label>
          <label>边缘羽化 <output></output><input class="rt-blur" type="range" min="0" max="24" value="8"></label>
          <label>本地模型<select class="rt-model"></select></label>
          <label>描述修改位置和内容<textarea rows="3" maxlength="2000" placeholder="例如，把右上角的天空改成星空"></textarea></label>
          <p>薄荷色区域使用图生图结果，其余区域保留底图。创建分支后可调整参数，再点击生成。</p>
        </div>
        <small role="status"></small>
        <button class="rt-apply"></button>
      </aside>
    </main>`;
  const find=s=>dialog.querySelector(s),el=name=>find('.rt-'+name);
  const view=find('canvas'),ctx=view.getContext('2d'),size=el('size'),submit=el('apply'),note=find('small');
  const ai=el('model'),text=find('textarea');
  for(const m of models)ai.add(new Option(m.name,m.id));
  if(models.some(m=>m.id===model))ai.value=model;
  text.value=prompt;
  const image=new Image(),oldMask=new Image();
  image.src=asset.url;
  if(maskUrl)oldMask.src=maskUrl;
  try{await Promise.all([image.decode(),maskUrl&&oldMask.decode()]);}
  catch{throw Error('无法打开原图或蒙版，请检查素材');}
  if(document.querySelector('dialog[open]'))return;
  const iw=image.naturalWidth,ih=image.naturalHeight;
  const native=iw*ih<=16777216&&Math.max(iw,ih)<=8192;
  if(native)size.add(new Option('原尺寸 · '+iw+' × '+ih,'original'));
  if(native&&iw*ih<=4194304&&Math.max(iw,ih)<=4096)size.add(new Option('2 倍 · '+iw*2+' × '+ih*2,'double'));
  const preset=iw/ih>1.2?'768x512':ih/iw>1.2?'512x768':iw>=768?'768x768':'512x512';
  let mode,base,mask,drag,erase=false,busy=false,x=.5,y=.5,dx=0,dy=0;
  const strokes=[];
  const val=name=>Number(el(name).value);
  const width=()=>view.width,height=()=>view.height;
  function render(){
    ctx.clearRect(0,0,width(),height());
    ctx.drawImage(base,0,0);
    if(mode!=='crop'){
      ctx.globalAlpha=.48;ctx.drawImage(mask,0,0);ctx.globalAlpha=1;
    }
    el('undo').disabled=!strokes.length;
    el('brush').setAttribute('aria-pressed',String(!erase));
    el('erase').setAttribute('aria-pressed',String(erase));
  }
  function reset(){
    strokes.length=0;
    const w=width(),h=height(),c=base.getContext('2d');
    const factor=mode==='extend'?Math.min(w/iw,h/ih)*val('fill')/100:
      Math.max(w/iw,h/ih)*(mode==='crop'?val('zoom'):1);
    const a=Math.max(1,Math.round(iw*factor)),b=Math.max(1,Math.round(ih*factor));
    dx=w-a;dy=h-b;
    const l=Math.round(dx*x),t=Math.round(dy*y);
    c.clearRect(0,0,w,h);c.imageSmoothingQuality='high';
    c.drawImage(image,l,t,a,b);
    if(mode!=='crop'){
      const m=mask.getContext('2d');
      m.clearRect(0,0,w,h);m.fillStyle='#6fffd3';
      if(mode==='extend'){
        // Reflect a band at each boundary. Limit its depth to avoid copying central subjects.
        const left=Math.min(l,Math.ceil(a/4)),right=Math.min(w-l-a,Math.ceil(a/4));
        const top=Math.min(t,Math.ceil(b/4)),bottom=Math.min(h-t-b,Math.ceil(b/4));
        c.save();c.scale(-1,1);
        if(l)c.drawImage(base,l,t,left,b,-l,t,l,b);
        if(l+a<w)c.drawImage(base,l+a-right,t,right,b,-w,t,w-a-l,b);
        c.restore();c.save();c.scale(1,-1);
        if(t)c.drawImage(base,0,t,w,top,0,-t,w,t);
        if(t+b<h)c.drawImage(base,0,t+b-bottom,w,bottom,0,-h,w,h-t-b);
        c.restore();
        el('fill').previousElementSibling.value=val('fill')+'%';
        m.fillRect(0,0,w,h);m.clearRect(l,t,a,b);
      }else if(maskUrl){
        m.drawImage(oldMask,0,0,w,h);
        const data=m.getImageData(0,0,w,h);
        for(let i=0;i<data.data.length;i+=4){
          data.data[i+3]=data.data[i];data.data[i]=111;data.data[i+1]=255;data.data[i+2]=211;
        }
        m.putImageData(data,0,0);
      }
    }
    render();
  }
  function resize(){
    const [w,h]=size.value==='original'?[iw,ih]:size.value==='double'?[iw*2,ih*2]:size.value.split('x').map(Number);
    view.width=w;view.height=h;base=canvas(w,h);mask=mode==='crop'?null:canvas(w,h);
    if(mode==='extend')el('fill').value=Math.abs(w/h-iw/ih)>.01?100:76;
    el('dim').textContent=iw+' × '+ih+'  →  '+w+' × '+h+
      (mode==='paint'&&Math.abs(w/h-iw/ih)>.001?' · 居中裁剪':'');
    x=y=.5;el('x').value=el('y').value=50;el('zoom').value=1;
    note.textContent='';reset();
  }
  function switchTo(next){
    mode=next;
    for(const b of dialog.querySelectorAll('[data-mode]'))b.setAttribute('aria-pressed',String(b.dataset.mode===mode));
    const crop=mode==='crop';
    el('crop').hidden=!crop;el('ai').hidden=crop;el('extend').hidden=mode!=='extend';
    el('brush').parentElement.hidden=el('radius').parentElement.hidden=mode==='extend';
    view.style.cursor=mode==='paint'?'crosshair':'move';
    el('blur').value=mode==='extend'?18:maskUrl?0:8;
    el('blur').oninput();
    for(const o of size.options)if(!o.value.includes('x'))o.hidden=!crop;
    size.value=crop&&native?'original':preset;
    submit.textContent=crop?'另存到画布':'创建重绘分支';
    resize();
  }
  function point(e){
    const r=view.getBoundingClientRect();
    return [(e.clientX-r.left)*width()/r.width,(e.clientY-r.top)*height()/r.height];
  }
  function stroke(e){
    const [a,b]=point(e);
    if(mode==='paint'){
      const m=mask.getContext('2d');
      m.globalCompositeOperation=erase?'destination-out':'source-over';
      m.lineWidth=val('radius');m.lineCap='round';m.strokeStyle=erase?'black':'#6fffd3';
      m.beginPath();m.moveTo(drag.a,drag.b);m.lineTo(a===drag.a?a+.01:a,b);m.stroke();
      m.globalCompositeOperation='source-over';
      drag.a=a;drag.b=b;render();
    }else{
      const clamp=u=>Math.max(0,Math.min(1,u));
      if(dx)x=clamp(drag.x+(a-drag.a)/dx);
      if(dy)y=clamp(drag.y+(b-drag.b)/dy);
      el('x').value=x*100;el('y').value=y*100;reset();
    }
  }
  view.onpointerdown=e=>{
    if(busy||e.button||drag)return;
    note.textContent='';
    view.setPointerCapture(e.pointerId);
    const [a,b]=point(e);
    drag={a,b,x,y};
    if(mode==='paint'){
      strokes.push(mask.getContext('2d').getImageData(0,0,width(),height()));
      if(strokes.length>16)strokes.shift();
    }
    stroke(e);
  };
  view.onpointermove=e=>{if(drag&&view.hasPointerCapture(e.pointerId))stroke(e);};
  view.onlostpointercapture=()=>drag=null;
  el('undo').onclick=()=>{if(strokes.length){mask.getContext('2d').putImageData(strokes.pop(),0,0);render();}};
  dialog.onkeydown=e=>{
    if(!busy&&mode==='paint'&&(e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='z'&&!e.target.matches('textarea,input')){
      e.preventDefault();el('undo').click();
    }
  };
  el('reset').onclick=reset;
  el('brush').onclick=()=>{erase=false;render();};
  el('erase').onclick=()=>{erase=true;render();};
  for(const key of ['blur','radius']){
    const input=el(key);
    input.oninput=()=>input.previousElementSibling.value=input.value+' px';
    input.oninput();
  }
  for(const key of ['zoom','fill','x','y'])el(key).oninput=()=>{
    if(mode==='crop'){x=val('x')/100;y=val('y')/100;}
    reset();
  };
  for(const b of dialog.querySelectorAll('[data-mode]'))b.onclick=()=>{if(mode!==b.dataset.mode)switchTo(b.dataset.mode);};
  size.onchange=resize;
  submit.onclick=async()=>{
    if(busy)return;
    if(mask&&!text.value.trim()){note.textContent='请描述想修改的位置和内容';text.focus();return;}
    let matte;
    if(mask){
      const w=width(),h=height(),data=mask.getContext('2d').getImageData(0,0,w,h);
      let any=false;
      for(let i=0;i<data.data.length;i+=4){
        const alpha=data.data[i+3];
        if(alpha)any=true;
        data.data[i]=data.data[i+1]=data.data[i+2]=alpha;data.data[i+3]=255;
      }
      if(!any){note.textContent='请用画笔标出重绘区域，或调整扩图占比';return;}
      matte=canvas(w,h);
      const c=matte.getContext('2d');
      c.putImageData(data,0,0);
      if(val('blur')){
        c.filter='blur('+val('blur')+'px)';
        c.drawImage(matte,0,0);
      }
    }
    busy=true;find('main').inert=true;note.textContent='正在保存…';
    try{
      const source=await upload(base,mode==='crop'?'裁剪副本':mode==='paint'?'局部重绘底图':'扩图底图');
      const edit=matte&&await upload(matte,'重绘蒙版');
      await apply({source,mask:edit?.url,prompt:text.value.trim(),size:size.value,model:ai.value});
      dialog.close();
    }catch(e){note.textContent=e.message;}
    finally{busy=false;find('main').inert=false;}
  };
  dialog.oncancel=e=>{if(busy)e.preventDefault();};
  el('close').onclick=()=>{if(!busy)dialog.close();};
  dialog.onclose=()=>dialog.remove();
  document.body.append(dialog);switchTo(models.length||maskUrl?'paint':'crop');dialog.showModal();
}
