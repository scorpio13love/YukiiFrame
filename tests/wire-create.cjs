/** Native pointer and keyboard coverage for wire menus and atomic edits. */
const assert=require('node:assert/strict');
const {chromium}=require('playwright');

(async()=>{
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
    const p=await browser.newPage({baseURL:process.env.YUKII_URL,viewport:{width:1440,height:900}});
    const errors=[];
    p.on('pageerror',e=>errors.push(e.message));
    p.setDefaultTimeout(5000);
    await p.goto('/',{waitUntil:'networkidle'});
    const menu=p.locator('#menu');
    async function save(){
      await p.click('#saved');
      await p.waitForFunction(()=>document.getElementById('saved').textContent==='本机已保存');
      const id=new URL(p.url()).searchParams.get('project');
      return (await (await p.request.get('/api/projects/'+id)).json()).document;
    }
    async function drag(selector){
      const port=await p.locator(selector).first().boundingBox();
      const dest=await p.evaluate(()=>{
        for(let y=145;y<innerHeight-100;y+=50)for(let x=180;x<innerWidth-170;x+=65){
          const hit=document.elementFromPoint(x,y);
          if(hit?.closest('#canvas')&&!hit.closest('.node,button,.frame,svg'))return {x,y};
        }
      });
      assert.ok(port&&dest,'visible socket and blank canvas');
      await p.mouse.move(port.x+port.width/2,port.y+port.height/2);
      await p.mouse.down();
      await p.mouse.move(dest.x,dest.y,{steps:12});
      await p.mouse.up();
      await menu.locator('.wire-actions').waitFor();
    }
    async function wire(port,kind='right'){
      const point=await p.locator('#links path.'+port).first().evaluate(path=>{
        for(const fraction of [.5,.35,.65,.2,.8]){
          const pos=path.getPointAtLength(path.getTotalLength()*fraction).matrixTransform(path.getScreenCTM());
          if(document.elementFromPoint(pos.x,pos.y)?.dataset.edge===path.dataset.edge)return [pos.x,pos.y];
        }
      });
      assert.ok(point,'clickable '+port+' wire');
      if(kind==='double')await p.mouse.dblclick(...point);
      else await p.mouse.click(...point,{button:kind});
    }
    const original=await save();
    const unchanged=async()=>{
      const doc=await save();
      assert.deepEqual(doc.nodes,original.nodes);
      assert.deepEqual(doc.edges,original.edges);
    };
    await drag('.text .out');
    await menu.locator('.wire-text-video').waitFor();
    await p.keyboard.press('Escape');
    await unchanged();
    await drag('.text .out');
    await menu.locator('.wire-text-video').click();
    const film=await save();
    const video=film.nodes.find(n=>n.video);
    assert.ok(video?.h3);
    assert.ok(film.edges.some(e=>e.from==='textNode'&&e.port==='text'&&e.to===video.id));
    assert.ok(film.edges.some(e=>e.from===video.id&&e.port==='result'));
    await p.click('#undo');
    await unchanged();
    await p.click('#fit');
    await drag('.text .out');
    await p.keyboard.press('ArrowDown');
    await p.keyboard.press('Enter');
    let d=await save();
    assert.equal(d.nodes.length,4);
    assert.ok(d.edges.some(e=>e.from==='textNode'&&e.to===d.nodes.at(-1).id));
    await p.click('#undo');
    await unchanged();
    await p.click('#fit');
    await drag('.gen .in[data-port=text]');
    await menu.locator('.wire-copy').click();
    d=await save();
    assert.equal(d.nodes.at(-1).prompt,original.nodes[0].prompt);
    assert.equal(d.edges.find(e=>e.port==='text').from,d.nodes.at(-1).id);
    await p.click('#undo');
    await unchanged();
    await p.click('#fit');
    await wire('text','left');
    await p.click('#selection .wire-insert');
    d=await save();
    assert.equal(d.nodes.length,5);
    assert.equal(d.edges.filter(e=>e.port==='text').length,2);
    assert.ok(d.edges.some(e=>e.port==='image'&&e.to==='genNode'));
    await p.click('#undo');
    await unchanged();
    await p.click('#fit');
    await wire('result','double');
    await menu.locator('.wire-insert').click();
    const pass=await save();
    assert.equal(pass.nodes.length,5);
    assert.equal(pass.edges.length,5);
    assert.equal(await p.locator('#links path.text[d*=" L "]').count(),1,'shared prompt clears the row');
    assert.ok(pass.edges.some(e=>e.from==='genNode'&&e.to===pass.nodes.at(-1).id));
    assert.ok(pass.edges.some(e=>e.from===pass.nodes.at(-2).id&&e.to==='imageNode'));
    await p.click('#undo');
    await unchanged();
    await p.click('#redo');
    await p.reload({waitUntil:'networkidle'});
    const restored=await save();
    assert.deepEqual(restored.edges,pass.edges);
    await p.click('#fit');
    await wire('image');
    await menu.locator('.wire-insert').click();
    d=await save();
    assert.equal(d.nodes.length,7);
    assert.equal(d.edges.filter(e=>e.port==='image').length,2);
    assert.deepEqual(errors,[]);
    console.log('PASS wire-drop keyboard and cancellation, copied prompt, all three insertions, undo, redo and reload');
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
