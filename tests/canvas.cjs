/** Exercise graph operations and project persistence without running inference. */
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const baseURL=process.env.YUKII_URL||'http://127.0.0.1:7821';
(async()=>{
  const browser=await chromium.launch({channel:'chrome',headless:true});
  const p=await browser.newPage({baseURL,viewport:{width:1440,height:900}});
  p.setDefaultTimeout(4500);
  const errors=[];
  p.on('pageerror',e=>{errors.push(e.message);console.error(e)});
  async function assertCount(selector,n){assert.equal(await p.locator(selector).count(),n,selector);}
  async function drag(a,b){
    const x=await a.boundingBox(),y=await b.boundingBox();
    await p.mouse.move(x.x+x.width/2,x.y+x.height/2);
    await p.mouse.down();
    await p.mouse.move(y.x+y.width/2,y.y+y.height/2,{steps:12});
    await p.mouse.up();
  }
  try{
    await p.goto('/',{waitUntil:'networkidle'});
    const title='画布回归 · '+Date.now();
    await p.fill('#title',title);
    await p.mouse.dblclick(230,155);
    await p.locator('#menu').getByText('提示词',{exact:true}).click();
    await assertCount('.node.text',2);
    await p.locator('.text textarea').last().fill('a cabin');
    await p.click('#fit');
    await drag(p.locator('.text .out').last(),p.locator('.gen .in[data-port=text]'));
    await p.click('#saved');
    await p.waitForFunction(()=>document.getElementById('saved').textContent==='本机已保存');
    const id=await p.evaluate(()=>JSON.parse(localStorage.getItem('yukiiframe.current.v2')));
    const project=async()=>(await (await p.request.get('/api/projects/'+id)).json()).document;
    const d=await project();
    assert.equal(d.edges.find(e=>e.port==='text').from,d.nodes.at(-1).id);
    await p.locator('.gen h2').click();
    await p.keyboard.press('Control+d');
    await assertCount('.gen',2);
    await p.keyboard.press('Control+z');
    await assertCount('.gen',1);
    await p.keyboard.press('Control+Shift+z');
    await assertCount('.gen',2);
    await p.keyboard.press('Control+a');
    await p.keyboard.press('Control+g');
    await assertCount('.frame',1);
    await p.click('#fit');
    await p.click('#saved');
    await p.waitForFunction(()=>document.getElementById('saved').textContent==='本机已保存');
    await p.reload({waitUntil:'networkidle'});
    await assertCount('.frame',1);
    await assertCount('.gen',2);
    const coords=()=>p.locator('.node').evaluateAll(nodes=>nodes.map(n=>[n.offsetLeft,n.offsetTop]));
    const initial=await coords();
    await p.keyboard.press('Control+a');
    await p.click('#selection .arrange');
    await p.getByRole('button',{name:'纵向等距排开'}).click();
    const column=await coords();
    assert.equal(new Set(column.map(([x])=>x)).size,1);
    assert.equal(new Set(column.map(([,y])=>y)).size,column.length);
    await p.keyboard.press('Shift+ArrowRight');
    await p.keyboard.press('ArrowRight');
    assert.deepEqual(await coords(),column.map(([x,y])=>[x+11,y]));
    await p.click('#undo');
    assert.deepEqual(await coords(),column);
    await p.click('#undo');
    assert.deepEqual(await coords(),initial);
    await p.keyboard.press('Shift+l');
    const flow=await coords();
    assert.ok(flow[3][0]<flow[1][0]&&flow[1][0]<flow[2][0]);
    await p.click('#saved');
    await p.waitForFunction(()=>document.getElementById('saved').textContent==='本机已保存');
    await p.reload({waitUntil:'networkidle'});
    assert.deepEqual(await coords(),flow);
    assert.equal((await project()).groups.length,1);
    await p.click('#projects');
    await p.getByText('空白项目',{exact:true}).click();
    await p.waitForSelector('#empty:visible');
    await p.click('#projects');
    const search=p.getByRole('searchbox',{name:'搜索本机项目'});
    await search.waitFor();
    await assertCount('.project-list .item.current',1);
    assert.ok(await p.locator('.project-list').evaluate(list=>
      list.getBoundingClientRect().bottom<=document.querySelector('.project-actions').getBoundingClientRect().top));
    await search.fill('missing-'+title);
    await p.getByText('没有匹配的项目',{exact:true}).waitFor();
    await assertCount('.project-list .item:visible',0);
    await search.fill(title);
    await assertCount('.project-list .item:visible',1);
    await p.locator('.project-list').getByText(title,{exact:true}).click();
    await p.waitForSelector('.frame');
    await assertCount('.gen',2);
    await p.click('#assets');
    await p.setInputFiles('#file',{name:'示例.png',mimeType:'image/png',buffer:Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64')});
    await p.waitForSelector('.reference');
    await p.locator('.reference .toCut').click();
    await assertCount('.tl-clip',1);
    await p.click('#undo');
    await assertCount('.tl-clip',0);
    await p.click('#redo');
    await assertCount('.tl-clip',1);
    assert.deepEqual(errors,[]);
    console.log('Canvas, ports, undo/redo, groups, upload, timeline and project switching OK');
  }catch(e){
    if(process.env.YUKII_CAPTURE)await p.screenshot({path:'.local/canvas-error.png'});
    throw e;
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
