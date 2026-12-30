// Folding is a local viewing preference. Keep media and form controls mounted.
const folds=new WeakMap();
const dirty=new WeakSet();
const setters=new WeakMap();
function projectFolds(project){
  if(!folds.has(project)){
    let values;
    try{if(project.id)values=JSON.parse(localStorage.getItem('yukiiframe.fold.'+project.id));}catch{}
    folds.set(project,new Set(Array.isArray(values)?values:[]));
  }
  return folds.get(project);
}

export function flushFolds(project){
  if(!project.id||!dirty.has(project))return;
  try{
    localStorage.setItem('yukiiframe.fold.'+project.id,JSON.stringify([...projectFolds(project)].slice(-500)));
    dirty.delete(project);
  }catch{}
}

export function toggleCards(cards,fold){
  let persist;
  for(const card of cards)persist=setters.get(card)?.(fold)||persist;
  persist?.();
}

export function foldControl(root,n,project,draw){
  const heading=root.querySelector('h2');
  const control=document.createElement('button');
  control.className='card-fold';
  control.innerHTML='<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 9l7 7 7-7"/></svg>';
  heading.insertBefore(control,heading.querySelector('.more'));
  const set=projectFolds(project);
  const persist=()=>{
    dirty.add(project);
    flushFolds(project);
  };
  function apply(fold){
    if(fold){
      root.querySelectorAll('video,audio').forEach(m=>m.pause());
      set.add(n.id);
    }else set.delete(n.id);
    root.classList.toggle('is-folded',fold);
    control.title=fold?'展开节点':'折叠节点';
    control.setAttribute('aria-label',control.title);
    control.setAttribute('aria-expanded',String(!fold));
    return persist;
  }
  setters.set(root,apply);
  apply(set.has(n.id));
  control.onclick=()=>{apply(!set.has(n.id))();draw();};
}

export function installCommands({button,entries,ready,before,decorate,guarded}){
  const box=document.createElement('dialog');
  box.id='canvasCommands';
  box.setAttribute('aria-label','搜索节点与操作');
  box.innerHTML='<div class="cc-input"><i data-icon="search"></i><input autofocus spellcheck="false" aria-label="搜索" placeholder="输入操作、节点编号或提示词…" maxlength="128"><button aria-label="关闭搜索">Esc</button></div>'+
    '<div class="cc-tabs"><button>快捷操作</button><button>画布节点</button></div>'+
    '<div class="cc-list"></div><div class="cc-foot"><span></span>↑ ↓ 选择　↵ 确认</div>';
  document.body.append(box);
  decorate(box);
  const input=box.querySelector('input'),list=box.querySelector('.cc-list');
  const tabs=[...box.querySelectorAll('.cc-tabs button')];
  const count=box.querySelector('.cc-foot span');
  let data,active=0,category=0;
  function choose(i){
    const options=list.children;
    if(!options.length)return;
    options[active]?.classList.remove('cc-active');
    active=(i+options.length)%options.length;
    options[active].classList.add('cc-active');
    options[active].scrollIntoView({block:'nearest'});
  }
  function show(){
    const q=input.value.trim().toLowerCase();
    const rows=q?[...data.commands,...data.nodes]:category?data.nodes:data.commands;
    const matches=rows.filter(([label,,,detail])=>(label+' '+(detail||'')).toLowerCase().includes(q));
    tabs.forEach((b,i)=>b.setAttribute('aria-pressed',String(!q&&i===category)));
    count.textContent=matches.length+' 项';
    list.replaceChildren();
    for(const [label,icon,run,detail,shortcut] of matches){
      const item=document.createElement('button');
      item.dataset.icon=icon;
      const title=document.createElement('strong');
      title.textContent=label;
      item.append(title);
      if(detail||shortcut){
        const note=document.createElement('small');
        note.textContent=(shortcut||detail).slice(0,120);
        item.append(note);
      }
      item.onclick=guarded(()=>{
        box.close();
        if(ready())return run();
      });
      list.append(item);
    }
    decorate(list);
    list.scrollTop=0;
    choose(0);
  }
  function open(){
    if(!ready()||document.querySelector('dialog[open]'))return;
    before();
    data=entries();
    tabs[1].textContent='画布节点 · '+data.nodes.length;
    box.showModal();
    tabs[0].click();
  }
  tabs.forEach((tab,i)=>tab.onclick=()=>{category=i;input.value='';show();input.focus();});
  input.oninput=show;
  box.querySelector('.cc-input button').onclick=()=>box.close();
  box.onclick=e=>{if(e.target===box)box.close();};
  box.onclose=()=>{
    if(box.open)return;
    data=null;list.replaceChildren();input.value='';
  };
  box.onkeydown=e=>{
    if(e.isComposing)return;
    if(e.key==='ArrowDown'||e.key==='ArrowUp'){
      e.preventDefault();
      choose(active+(e.key==='ArrowDown'?1:-1));
      input.focus();
    }else if(e.key==='Enter'&&e.target===input){
      e.preventDefault();list.children[active]?.click();
    }
  };
  button.onclick=open;
  document.addEventListener('keydown',e=>{
    if(!(e.ctrlKey||e.metaKey)||e.key.toLowerCase()!=='k'||e.isComposing||e.altKey)return;
    if(!ready()||document.querySelector('dialog[open]'))return;
    e.preventDefault();
    open();
  });
}
