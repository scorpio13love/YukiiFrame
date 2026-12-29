/** Two live tabs, two projects and real uploaded images. Never touch the OS clipboard. */
const assert=require('node:assert/strict');
const {chromium}=require('playwright');

async function fixtures(page){
  const G=await import('../web/graph.js');
  const source=G.createDocument(),target=G.createDocument(true);
  const [text,gen,result]=source.nodes;
  text.prompt='Private prompt '+G.uid();
  for(const color of ['red','blue']){
    const base64=await page.evaluate(fill=>{
      const c=document.createElement('canvas');
      c.width=160;c.height=90;
      const ctx=c.getContext('2d');
      ctx.fillStyle=fill;ctx.fillRect(0,0,160,90);
      return c.toDataURL().split(',')[1];
    },color);
    const res=await page.request.post('/api/assets',{data:Buffer.from(base64,'base64'),
      headers:{'Content-Type':'image/png','X-File-Name':color+'.png'}});
    assert.ok(res.ok(),await res.text());
    source.assets.push(await res.json());
  }
  const [red,blue]=source.assets;
  gen.versions=source.assets.map((asset,i)=>({...asset,params:{seed:40+i,steps:4}}));
  result.pinned=red.id;
  G.group(source,new Set(source.nodes.map(n=>n.id)),'雪山');
  G.addNode(source,'text',0,500,{prompt:'Excluded node'});
  target.assets.push(blue);
  G.addNode(target,'text',0,0,{prompt:'Existing node'});
  for(const [doc,asset] of [[source,red],[target,blue]]){
    doc.timeline={width:1280,height:720,fps:24,audio:[],clips:[{
      id:G.uid(),kind:'image',name:asset.name,assetId:asset.id,url:asset.url,start:0,duration:1,
    }]};
  }
  async function create(document,title){
    const res=await page.request.post('/api/projects',{data:{document,title}});
    assert.ok(res.ok(),await res.text());
    return (await res.json()).id;
  }
  const title='Target '+G.uid();
  return {a:await create(source,'Private '+G.uid()),b:await create(target,title),title,red,blue};
}

// Allow genuine keyboard shortcuts to reach the app first. Substitute only the
// browser's default clipboard action, with independent per-tab DataTransfers.
function installClipboard(){
  window.testClipboard={text:'',writes:[]};
  const state=window.testClipboard;
  function write(text,types=['text/plain']){
    state.text=text;
    state.writes.push({text,types});
  }
  Object.defineProperty(navigator,'clipboard',{value:{
    async writeText(text){write(text);},async readText(){return state.text;},
  }});
  window.addEventListener('keydown',event=>{
    if(!event.ctrlKey||event.defaultPrevented)return;
    const type={c:'copy',v:'paste'}[event.key.toLowerCase()];
    if(!type)return;
    event.preventDefault();
    const data=new DataTransfer();
    if(type==='paste')data.setData('text/plain',state.text);
    const handled=!event.target.dispatchEvent(new ClipboardEvent(type,{
      bubbles:true,cancelable:true,clipboardData:data,
    }));
    state.handled=handled;
    if(type==='copy'){
      if(handled)write(data.getData('text/plain'),[...data.types]);
      else if(event.target instanceof HTMLTextAreaElement){
        const el=event.target;
        write(el.value.slice(el.selectionStart,el.selectionEnd));
      }
    }
    if(type==='paste'&&!handled&&event.target instanceof HTMLTextAreaElement)
      document.execCommand('insertText',false,state.text);
  });
}

const dialog='dialog#fragmentDialog[open]';
async function paste(page,mode,shortcut='Control+v'){
  await page.keyboard.press(shortcut);
  await page.locator(dialog+' [data-mode="'+mode+'"]').click();
}
async function apply(page){
  await page.locator(dialog+' .fragment-apply').click();
  await page.locator(dialog).waitFor({state:'hidden'});
}
async function save(page){
  await page.click('#saved');
  await page.waitForFunction(()=>document.querySelector('#saved').textContent==='本机已保存');
}

(async()=>{
  const baseURL=process.env.YUKII_URL;
  assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(baseURL)&&new URL(baseURL).port!=='7821',
    'Use the isolated YUKII_URL from tools/test_browser.py');
  const browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-gpu']});
  try{
    const context=await browser.newContext({baseURL,viewport:{width:1480,height:970},serviceWorkers:'block'});
    context.setDefaultTimeout(8000);
    await context.addInitScript(installClipboard);
    const errors=[],writes=[];
    context.on('page',page=>page.on('pageerror',err=>errors.push(err.message)));
    context.on('request',req=>{
      if(req.method()==='PUT'&&req.url().includes('/api/projects/'))writes.push(req.url());
    });
    const src=await context.newPage(),dst=await context.newPage();
    const {a,b,title,red,blue}=await fixtures(src);
    const get=async id=>(await context.request.get('/api/projects/'+id)).json();
    const project=async()=>(await get(b)).document;
    await src.goto('/?project='+a,{waitUntil:'networkidle'});
    await dst.goto('/?project='+b,{waitUntil:'networkidle'});
    const original=await get(a),initial=await get(b);
    const before=initial.document,source=original.document;
    const prompt=src.locator('#textNode textarea');
    await src.click('#textNode h2');
    await prompt.selectText();
    await src.keyboard.press('Control+c');
    assert.equal(await src.evaluate(()=>testClipboard.text),source.nodes[0].prompt);
    const copy=async selector=>{
      await src.click(selector+' h2');
      await src.evaluate(()=>{testClipboard.writes=[];});
      await src.keyboard.press('Control+c');
      assert.ok(await src.evaluate(()=>testClipboard.handled),'Canvas copy must replace any stale text selection');
      const {text,writes}=await src.evaluate(()=>testClipboard);
      assert.match(text,/^YukiiFrame:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      assert.deepEqual(writes,[{text,types:['text/plain']}]);
      return text;
    };
    const token=await copy('#genNode');
    // Pass just the token. The second tab must recover the graph via the app.
    await dst.evaluate(text=>{testClipboard.text=text;},token);
    await paste(dst,'media');
    await dst.keyboard.press('Escape');
    await dst.locator(dialog).waitFor({state:'hidden'});
    assert.deepEqual(await get(b),initial);
    assert.ok(await dst.isDisabled('#undo'));
    assert.deepEqual(writes,[]);
    await paste(dst,'branch');
    await apply(dst);
    assert.equal(await dst.locator('.node').count(),4);
    assert.equal(await dst.locator('.node.selected').count(),1);
    assert.equal(await dst.locator('.gen.selected').count(),1);
    await save(dst);
    const branched=await project();
    assert.deepEqual(branched.timeline,before.timeline);
    assert.deepEqual(branched.nodes[0],before.nodes[0]);
    const fresh=branched.nodes.slice(1);
    const node=type=>fresh.find(n=>n.type===type);
    assert.equal(node('text').prompt,source.nodes[0].prompt);
    assert.deepEqual(node('gen').versions,source.nodes[1].versions);
    assert.equal(node('result').pinned,red.id);
    const ids=doc=>[...doc.nodes,...doc.edges,...doc.groups].map(n=>n.id);
    const all=[...ids(source),...ids(branched)];
    assert.equal(new Set(all).size,all.length);
    assert.equal(branched.groups.length,1);
    assert.equal(branched.groups[0].name,'雪山');
    assert.deepEqual(new Set(branched.groups[0].ids),new Set(fresh.map(n=>n.id)));
    assert.equal(branched.edges.length,2);
    for(const [port,from,to] of [['text','text','gen'],['result','gen','result']])
      assert.ok(branched.edges.some(e=>e.port===port&&e.from===node(from).id&&e.to===node(to).id));
    await dst.click('#undo');
    assert.equal(await dst.locator('.node').count(),1);
    assert.ok(await dst.isDisabled('#undo'));
    await dst.click('#redo');
    await save(dst);
    assert.deepEqual((await project()).nodes,branched.nodes);
    await paste(dst,'media');
    await apply(dst);
    await save(dst);
    const latest=await project();
    assert.equal(latest.nodes.length,5);
    assert.equal(latest.nodes.at(-1).asset.url,blue.url);
    await dst.close();

    // Copy a locked result, then switch projects without reloading the source window.
    const second=await copy('#imageNode');
    assert.notEqual(second,token);
    writes.length=0;
    await src.click('#projects');
    await src.locator('#panel .item').filter({hasText:title}).getByText('打开项目').click();
    await src.waitForFunction(title=>document.querySelector('#title').value===title,title);
    assert.deepEqual(await get(a),original);
    await paste(src,'branch');
    await src.keyboard.press('Escape');
    await src.locator(dialog).waitFor({state:'hidden'});
    assert.deepEqual(writes,[]);
    assert.deepEqual(await project(),latest);
    assert.ok(await src.isDisabled('#undo'));
    await src.evaluate(()=>{testClipboard.text='external text';});
    for(let i=1;i<=2;i++){
      await paste(src,'media','Control+Shift+v');
      await apply(src);
      await save(src);
      const doc=await project();
      assert.equal(doc.nodes.length,5+i);
      assert.equal(doc.nodes.at(-1).type,'asset');
      assert.equal(doc.nodes.at(-1).asset.url,red.url);
      assert.deepEqual(doc.assets.map(a=>a.url).sort(),[red.url,blue.url].sort());
      assert.equal(new Set(ids(doc)).size,ids(doc).length);
      assert.deepEqual(doc.nodes.slice(0,5),latest.nodes);
      assert.deepEqual(doc.edges,branched.edges);
      assert.deepEqual(doc.groups,branched.groups);
      assert.deepEqual(doc.timeline,before.timeline);
    }
    await src.click('#fragmentPaste');
    await src.locator(dialog).waitFor();
    await src.keyboard.press('Escape');
    await src.locator(dialog).waitFor({state:'hidden'});
    await src.click('#fragmentClear');
    await src.locator('#fragmentShelf').waitFor({state:'hidden'});
    await src.reload({waitUntil:'networkidle'});
    assert.equal(await src.locator('.node').count(),7);
    assert.equal(await src.locator('.reference').count(),3);
    await src.click('#fit');
    await src.click('.gen h2');
    await src.keyboard.press('Control+d');
    assert.equal(await src.locator('.gen').count(),2);
    await src.click('#undo');
    assert.equal(await src.locator('.gen').count(),1);
    await src.evaluate(()=>{testClipboard.text='plain clipboard text';});
    const field=src.locator('.text textarea').first();
    await field.selectText();
    await src.keyboard.press('Control+v');
    assert.equal(await field.inputValue(),'plain clipboard text');
    assert.equal(await src.locator(dialog).count(),0);
    await src.click('#fit');
    await src.evaluate(async()=>{
      const canvas=document.createElement('canvas');
      const blob=await new Promise(resolve=>canvas.toBlob(resolve));
      const data=new DataTransfer();
      data.items.add(new File([blob],'external.png',{type:'image/png'}));
      document.body.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:data}));
    });
    await src.waitForFunction(()=>document.querySelectorAll('.node').length===8);
    assert.equal(await src.locator(dialog).count(),0);
    assert.deepEqual(await get(a),original);
    assert.deepEqual(errors,[]);
    console.log('Private graph transfer, clipboard fallbacks, undo/redo and persistence passed.');
  }finally{await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
