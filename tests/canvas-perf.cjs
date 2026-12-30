/** Bound graph redraw work by checking DOM changes, independent of CPU speed. */
const assert=require('node:assert/strict');
const {chromium}=require('playwright');

(async()=>{
  const baseURL=process.env.YUKII_URL;
  assert.ok(baseURL,'Run with tools/test_browser.py and an isolated library');
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
    const page=await browser.newPage({baseURL,viewport:{width:1440,height:900}});
    page.setDefaultTimeout(5000);
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.goto('/',{waitUntil:'networkidle'});
    const document=await page.evaluate(async()=>{
      const G=await import('/graph.js'),doc=G.createDocument(true);
      for(let i=0;i<50;i++){
        const x=i%5*1210,y=Math.floor(i/5)*500;
        const a=G.addNode(doc,'text',x,y+60,{prompt:G.sample});
        const b=G.addNode(doc,'gen',x+365,y);
        const c=G.addNode(doc,'result',x+750,y);
        G.connect(doc,a,b);
        G.connect(doc,b,c);
        G.group(doc,new Set([a.id,b.id,c.id]));
      }
      doc.view={x:158,y:135,k:1};
      return doc;
    });
    const response=await page.request.post('/api/projects',{data:{title:'Canvas stress',document}});
    assert.equal(response.status(),201);
    const {id}=await response.json();
    await page.goto('/?project='+id,{waitUntil:'networkidle'});
    assert.equal(await page.locator('.node').count(),150);
    assert.equal(await page.locator('#links path').count(),200);
    assert.equal(await page.locator('#groups .frame').count(),50);
    // Measure exact pointer deltas even when another row has nearby centers.
    await page.click('#create');
    await page.click('.toggle-snap');
    await page.evaluate(()=>{
      window.changed=new Set();
      window.rebuilt=false;
      window.reads=0;
      // Only count node measurements. The viewport itself still needs to be sized.
      for(const name of ['offsetWidth','offsetHeight']){
        const descriptor=Object.getOwnPropertyDescriptor(HTMLElement.prototype,name);
        Object.defineProperty(HTMLElement.prototype,name,{...descriptor,get(){
          if(this.classList.contains('node'))window.reads++;
          return descriptor.get.call(this);
        }});
      }
      const observer=new MutationObserver(records=>{
        for(const r of records){
          if(r.type==='childList')window.rebuilt=true;
          else window.changed.add(r.target.dataset.edge);
        }
      });
      observer.observe(document.querySelector('#links'),{childList:true,subtree:true,attributeFilter:['d']});
      observer.observe(document.querySelector('#groups'),{childList:true});
    });
    const updates=()=>page.evaluate(()=>[window.rebuilt,[...window.changed]]);
    const frame=page.locator('#groups .frame').first();
    const card=page.locator('.text h2').first();
    const before=await card.boundingBox();
    await page.mouse.move(115,100);
    await page.mouse.down({button:'middle'});
    const settle=()=>page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
    await settle();
    await page.evaluate(()=>window.reads=0);
    await page.mouse.move(145,120,{steps:12});
    await page.mouse.up({button:'middle'});
    await settle();
    assert.equal(await page.evaluate(()=>window.reads),0,'panning reuses measured scene');
    assert.equal((await card.boundingBox()).x,before.x+30);
    assert.deepEqual(await updates(),[false,[]],'pan only affects the viewport');
    async function move(locator,dx,dy){
      const {x,y}=await locator.boundingBox();
      await page.mouse.move(x+20,y+15);
      await page.mouse.down();
      await settle();
      await page.evaluate(()=>window.reads=0);
      await page.mouse.move(x+20+dx,y+15+dy,{steps:12});
      await page.mouse.up();
      await settle();
      assert.ok(await page.evaluate(()=>window.reads)<200,'local moves reuse sizes of unrelated cards');
    }
    const wire=page.locator('#links path').first();
    const start=()=>wire.evaluate(el=>el.getPointAtLength(0).x);
    const origin=await start(),left=(await frame.boundingBox()).x;
    await move(card,-45,22);
    assert.equal(await start(),origin-45);
    assert.equal((await frame.boundingBox()).x,left-45);
    assert.deepEqual(await updates(),[false,[document.edges[0].id]],'only moved endpoint changes');
    await move(frame.locator('button'),25,0);
    assert.equal(await start(),origin-20);
    assert.equal((await frame.boundingBox()).x,left-20);
    assert.deepEqual(await updates(),[false,document.edges.slice(0,2).map(e=>e.id)],'both group edges move');
    assert.equal(await page.locator('#links path').evaluateAll(paths=>
      paths.every((p,i)=>i%2||p.getAttribute('d')===paths[i+1].getAttribute('d'))),true,'hit areas follow curves');
    await page.evaluate(()=>{window.changed.clear();window.reads=0;});
    await page.keyboard.press('Shift+ArrowRight');
    await settle();
    assert.equal(await start(),origin-10);
    assert.deepEqual(await updates(),[false,document.edges.slice(0,2).map(e=>e.id)],'nudge preserves unrelated wires');
    assert.ok(await page.evaluate(()=>window.reads)<30);
    await page.keyboard.press('Control+z');
    assert.equal(await start(),origin-20);
    await page.keyboard.press('Control+z');
    assert.equal(await start(),origin-45);
    assert.deepEqual(errors,[]);
    console.log('PASS 150 nodes, pan, local edge and group updates, hit areas and undo');
  }finally{await browser.close()}
})();
