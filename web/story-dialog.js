import {parseLines} from './story-plan.js';

const localImage=/^\/(?:api\/assets\/[a-f0-9]{64}|outputs\/[a-f0-9]{32}(?:\.input)?\.png)$/;
const formats={
  landscape:['横版','768 × 512','1024 × 576'],
  portrait:['竖版','512 × 768','576 × 1024'],
  square:['方形','512 × 512','768 × 768']
};
const pad=n=>String(n).padStart(2,'0');
function clock(seconds){
  const ms=Math.round(seconds*1000);
  return pad(Math.floor(ms/60000))+':'+pad(Math.floor(ms/1000)%60)+'.'+String(ms%1000).padStart(3,'0');
}
function add(parent,tag,cls,text){
  const el=document.createElement(tag);
  if(cls)el.className='sb-'+cls;
  if(text!=null)el.textContent=text;
  parent.append(el);
  return el;
}
function button(parent,cls,label,action){
  const b=add(parent,'button',cls,label);
  b.type='button';
  b.onclick=action;
  return b;
}
function field(parent,cls,title,tag='input'){
  const label=add(parent,'label','field',title);
  return add(label,tag,cls);
}
function toggle(parent,cls,text){
  const label=add(parent,'label','toggle');
  const input=add(label,'input',cls);
  input.type='checkbox';
  label.append(text);
  return input;
}

export function openStoryDialog({captions=[],prefill=false,reference,insert,close,h3=false}){
  const previous=document.activeElement;
  const history=[],future=[];
  let closed=false,busy=false,source=null,pending=null;
  const dialog=add(document.body,'dialog');
  dialog.id='storyboard';
  dialog.setAttribute('aria-labelledby','sb-title');
  const head=add(dialog,'header','head');
  add(head,'h2',null,'脚本分镜').id='sb-title';
  add(head,'span','limit','最多 24 镜');
  button(head,'close','×',dispose).ariaLabel='关闭脚本分镜';
  const body=add(dialog,'div','body');
  const editor=add(body,'section','editor');
  const actions=add(editor,'div','actions');
  const scriptLabel=add(actions,'label','heading','画面提示词');
  scriptLabel.htmlFor='sb-lines';
  const fromProject=button(actions,'captions','使用项目字幕',()=>load(captions,false));
  const browse=button(actions,'browse','打开 SRT',()=>file.click());
  const file=add(editor,'input','file');
  Object.assign(file,{type:'file',accept:'.srt',hidden:true});
  const lines=add(editor,'textarea','lines');
  lines.id='sb-lines';
  lines.placeholder='一行一镜，忽略空行。例如\n晨雾漫过松林，远处一座灯塔\n海浪涌向礁石，灯塔的光扫过镜头';
  lines.spellcheck=false;
  const scriptInfo=add(editor,'div','script-info');
  const origin=add(scriptInfo,'span','origin');
  const revisions=add(scriptInfo,'div','revisions');
  const undo=button(revisions,'undo','恢复上一份脚本',()=>restore(history,future));
  undo.title='逐步恢复切换范围或导入字幕前的画面提示词和字幕选项';
  const redo=button(revisions,'redo','重做',()=>restore(future,history));
  redo.title='取回刚才被替换的脚本、字幕范围和写入选项。继续编辑后不能重做。';
  const subtitle=add(editor,'div','subtitle');
  const range=add(subtitle,'div','range');
  const first=field(range,'first','首句','select');
  const last=field(range,'last','末句','select');
  const write=toggle(range,'write','同时写入字幕轨');
  const subtitleNote=add(subtitle,'div','subtitle-note');
  const draft=add(subtitle,'div','draft');
  subtitleNote.id='sb-subtitle-note';
  write.setAttribute('aria-describedby',subtitleNote.id);
  const style=field(editor,'style','公共画面提示词（可选）','textarea');
  style.placeholder='追加到每个镜头末尾，如清晨自然光、低饱和、电影质感';
  style.spellcheck=false;
  const basics=add(editor,'div','basics');
  const name=field(basics,'name','镜头组名称');
  Object.assign(name,{defaultValue:'脚本分镜',required:true,autocomplete:'off'});
  const seed=field(basics,'seed','首个种子 · 每镜 +1');
  Object.assign(seed,{type:'number',value:42,step:1,min:0,max:2147483647,required:true});
  const options=add(editor,'div','options');
  const format=field(options,'format','画幅','select');
  for(const [value,[title]] of Object.entries(formats))format.add(new Option(title,value));
  const mode=add(options,'div','mode');
  const video=toggle(mode,'video','图片 → 视频');
  const pixels=add(mode,'div','pixels');
  const ref=add(editor,'div','ref');
  const connect=toggle(ref,'reference','共用参考图');
  connect.checked=!!reference;
  connect.disabled=!reference;
  if(reference&&localImage.test(reference.url)){
    const thumb=add(ref,'img','thumb');
    thumb.alt='';
    thumb.onerror=()=>{thumb.hidden=true;};
    thumb.src=reference.url;
  }
  const refInfo=add(ref,'span','ref-info');
  const preview=add(body,'section','preview');
  const previewHead=add(preview,'div','preview-head');
  add(previewHead,'strong','heading','镜头顺序');
  const summary=add(previewHead,'span','summary');
  const path=add(preview,'div','path');
  const list=add(preview,'ol','list');
  list.tabIndex=0;
  list.ariaLabel='分镜预览';
  const empty=add(preview,'div','empty');
  add(empty,'strong',null,'从第一镜开始');
  add(empty,'p',null,'输入画面提示词，或把字幕填入脚本。每行将成为一条独立的生成分支。');
  const footer=add(dialog,'footer','footer');
  const feedback=add(footer,'div','feedback');
  const error=add(feedback,'div','error');
  error.setAttribute('role','alert');
  const notice=add(feedback,'div','notice');
  notice.setAttribute('role','status');
  button(footer,'inspect','看分镜',()=>{
    list.focus({preventScroll:true});
    preview.scrollIntoView({block:'start'});
  });
  button(footer,'cancel','取消',dispose);
  const confirm=button(footer,'apply','插入画布',()=>{
    if(!pending||closed||busy)return;
    try{
      if(insert(pending,write.checked&&!write.disabled?source.cues:null)===true)dispose();
      else error.textContent='未能插入分镜，请检查画布后重试。';
    }catch(e){error.textContent=e?.message||'插入分镜失败，请重试。';}
  });

  function dirty(){
    if(closed)return false;
    const group=name.value.trim();
    // Pre-filled project subtitles already exist on disk. Only protect
    // changes to these prompts or the other unsaved script fields.
    function unsaved({text,source}){
      if(!prefill||!source||source.imported)return !!text.trim();
      return text!==source.cues.map(cuePrompt).join('\n');
    }
    return !!(style.value.trim()||(group&&group!==name.defaultValue)||
      unsaved(snapshot())||history.some(unsaved)||future.some(unsaved));
  }
  function dispose(){
    if(closed)return;
    closed=true;
    history.length=future.length=0;
    if(dialog.open)dialog.close();
    dialog.remove();
    if(previous?.isConnected)previous.focus({preventScroll:true});
    close?.();
  }
  // Keep cue objects intact. Matching prompts follow their absolute cue
  // indices, while undo also preserves unpaired lines and whitespace.
  function snapshot(){
    return {source,text:lines.value,write:write.checked};
  }
  function restore(from,to){
    if(closed||busy||!from.length)return;
    to.push(snapshot());
    const draft=from.pop();
    lines.value=draft.text;
    source=draft.source;
    write.checked=draft.write;
    showRange();
    refresh();
    lines.focus();
  }
  function showRange(){
    const cues=source?.all||[];
    for(const select of [first,last]){
      select.replaceChildren();
      cues.forEach((cue,i)=>{
        const option=new Option('第 '+(i+1)+' 句',i);
        option.title=clock(cue.start)+' · '+cue.text;
        select.add(option);
      });
    }
    if(source){
      first.value=source.first;
      last.value=source.last;
    }
    lines.scrollTop=list.scrollTop=0;
  }
  function useRange(base,a,b,unpaired=false){
    if(source||lines.value.trim())history.push(snapshot());
    future.length=0;
    source={...base,first:a,last:b,cues:base.all.slice(a,b+1),unpaired};
    lines.value=source.prompts.slice(a,b+1).join('\n');
    write.checked=false;
    showRange();
    refresh();
  }
  function cuePrompt(c){
    return c.text.split('\n').map(s=>s.trim()).join(' ');
  }
  function load(all,imported){
    const prompts=all.map(cuePrompt);
    useRange({all,prompts,imported},0,Math.min(23,all.length-1));
  }
  function changeRange(from){
    if(busy||!source)return;
    let a=+first.value,b=+last.value;
    if(a===source.first&&b===source.last)return;
    const width=source.last-source.first;
    if(from===first)b=b<a?Math.min(source.all.length-1,a+width):Math.min(b,a+23);
    else a=a>b?Math.max(0,b-width):Math.max(a,b-23);
    const edits=lines.value.split('\n').filter(line=>line.trim());
    const prompts=source.prompts.slice();
    const unpaired=edits.length!==source.cues.length;
    if(!unpaired)prompts.splice(source.first,edits.length,...edits);
    useRange({...source,prompts},a,b,unpaired);
  }
  first.onchange=()=>changeRange(first);
  last.onchange=()=>changeRange(last);
  file.onchange=async()=>{
    const selected=file.files[0];
    file.value='';
    if(!selected||busy||closed)return;
    busy=true;
    refresh();
    try{
      const cues=await globalThis.YukiiCaptions.readSrt(selected);
      if(closed)return;
      busy=false;
      load(cues,true);
    }catch(e){
      if(closed)return;
      busy=false;
      write.checked=false;
      refresh(e?.message||'无法读取 SRT 字幕。');
    }
  };
  function sourceStatus(count){
    const aligned=source&&source.cues.length===count;
    const partial=source&&source.cues.length!==source.all.length;
    origin.textContent=source?(source.imported?'本地 SRT':'项目字幕')+' · '+
      (partial?'仅选第 '+(source.first+1)+'–'+(source.last+1)+' 句，共 '+source.all.length+' 句':source.all.length+' 句'):
      captions.length?'项目已有 '+captions.length+' 句字幕，可填入脚本。':'一行一镜，空行会跳过。';
    origin.classList.toggle('sb-partial',!!partial);
    undo.hidden=!history.length;
    redo.hidden=!future.length;
    revisions.hidden=undo.hidden&&redo.hidden;
    subtitle.hidden=!source;
    first.disabled=last.disabled=busy||!source||source.all.length<2;
    write.disabled=busy||!source?.imported||!!captions.length||!aligned;
    if(!busy&&write.disabled)write.checked=false;
    subtitleNote.textContent=captions.length?'项目已有字幕，不会覆盖原轨道。':
      !aligned?'镜头数须与所选 SRT 句数一致才能写入字幕。':
      '勾选后仅写入所选 '+count+' 句，保留原文和原始时码。';
    draft.textContent=source?.unpaired?'上一份提示词与字幕数量不同，已保留，可点「恢复上一份脚本」取回。':'';
    return aligned?source.cues:null;
  }
  function render(shots,settings,cues){
    const count=shots.length;
    summary.textContent=count+' 镜 · '+count*(settings.video?5:3)+' 个节点 · '+count*(settings.video?2:1)+' 次推理';
    const chain=[settings.referenceId?'提示词 + 参考图':'提示词','图片生成','结果'];
    if(settings.video)chain.push('视频生成','结果');
    path.textContent=chain.join('  →  ');
    path.hidden=!count;
    empty.hidden=!!count;
    list.hidden=!count;
    while(list.children.length>count)list.lastElementChild.remove();
    shots.forEach((text,i)=>{
      let row=list.children[i];
      if(!row){
        row=add(list,'li','row');
        row.dataset.index=i;
        const bar=add(row,'div','bar');
        add(bar,'span','number','镜头 '+pad(i+1));
        add(bar,'span','time');
        add(bar,'span','shot-seed');
        add(row,'div','prompt');
        add(row,'div','cue');
      }
      const cue=cues?.[i],time=row.querySelector('.sb-time');
      time.textContent=cue?clock(cue.start)+' – '+clock(cue.end):'';
      const value=settings.seed+i;
      row.querySelector('.sb-shot-seed').textContent=Number.isInteger(value)&&value>=0&&value<=2147483647?'种子 '+value:'种子无效';
      const prompt=row.querySelector('.sb-prompt');
      prompt.textContent=text;
      if(settings.style&&settings.style.length<=4000)add(prompt,'span','tail',', '+settings.style);
      prompt.title=prompt.textContent;
      const original=row.querySelector('.sb-cue');
      original.hidden=!cue;
      original.textContent=cue?'原字幕 · '+cue.text:'';
    });
  }
  function refresh(message=''){
    if(closed)return;
    pending=null;
    lines.readOnly=browse.disabled=undo.disabled=redo.disabled=file.disabled=busy;
    fromProject.disabled=busy||!captions.length;
    fromProject.title=captions.length?'每句填入一行，两行字幕合并成一行':'项目没有字幕';
    dialog.setAttribute('aria-busy',String(busy));
    const [,imageSize,svdSize]=formats[format.value];
    const videoSize=h3?{landscape:'384 × 224',portrait:'224 × 384',square:'384 × 384'}[format.value]:svdSize;
    pixels.textContent=video.checked?imageSize+' → '+videoSize:imageSize+' · 仅图片';
    refInfo.title=refInfo.textContent=reference?
      (connect.checked?'已连接 · ':'未连接 · ')+(reference.name||'选中图片'):'在画布选中一张图片后打开即可共用';
    let shots=[],problem='';
    try{shots=parseLines(lines.value);}
    catch(e){problem=e.message;}
    const cues=sourceStatus(shots.length);
    const settings={shots,name:name.value.trim(),style:style.value.trim(),seed:seed.valueAsNumber,
      video:video.checked,format:format.value,referenceId:connect.checked?reference.id:null};
    const suffixLength=settings.style?2+Array.from(settings.style.slice(0,4000)).length:0;
    const long=shots.findIndex(text=>Array.from(text).length+suffixLength>2000);
    if(!problem){
      if(!settings.name||Array.from(settings.name).length>60||/[\x00-\x1f\x7f]/.test(settings.name))
        problem='镜头组名称须为 1 至 60 个字符，不能含控制字符。';
      else if(!seed.validity.valid||settings.seed+shots.length-1>2147483647)
        problem='首个种子须为 0 至 '+(2147483648-shots.length)+' 的整数，给后续镜头留出递增空间。';
      else if(long>=0)problem='第 '+(long+1)+' 镜加上公共提示词后超过 2000 个字符。';
    }
    render(shots,settings,cues);
    error.textContent=message||(lines.value.trim()?problem:'');
    notice.textContent=busy?'正在本机读取字幕…':
      (write.checked?'插入分镜并写入所选 '+shots.length+' 条字幕。':'仅插入画布。')+'不会自动生成。';
    if(!busy&&!problem)pending=settings;
    confirm.disabled=!pending;
  }
  function edit(){
    future.length=0;
    refresh();
  }
  for(const field of [lines,name,style,seed])field.oninput=edit;
  for(const field of [format,video,connect,write])field.onchange=edit;
  dialog.onkeydown=dialog.onkeyup=e=>e.stopPropagation();
  dialog.oncancel=e=>{e.preventDefault();dispose();};
  dialog.onclose=dispose;
  if(prefill&&captions.length)load(captions,false);
  else refresh();
  dialog.showModal();
  lines.focus({preventScroll:true});
  return {close:dispose,dirty};
}
