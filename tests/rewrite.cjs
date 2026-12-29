/** Batch edits and forks of a storyboard, using the isolated browser runner. */
const assert=require('node:assert/strict');
const {chromium}=require('playwright');

const shots=['Pier [fog] [fog]','Cove [fog]','Lighthouse [fog]'];
async function fixture(page){
  const G=await import('../web/graph.js');
  const {buildBoard}=await import('../web/story-plan.js');
  async function post(route,data,headers){
    const response=await page.request.post('/api/'+route,{data,headers});
    assert.ok(response.ok(),await response.text());
    return response.json();
  }
  // Give the shared reference, locked take and latest take distinct,
  // decodable files. No generated-output URL needs to be intercepted.
  const images=await page.evaluate(()=>['navy','orange','teal'].map(color=>{
    const canvas=document.createElement('canvas');
    canvas.width=80;canvas.height=48;
    const ctx=canvas.getContext('2d');
    ctx.fillStyle=color;
    ctx.fillRect(0,0,canvas.width,canvas.height);
    return canvas.toDataURL().split(',')[1];
  }));
  const [reference,old,latest]=await Promise.all(images.map((data,i)=>post('assets',
    Buffer.from(data,'base64'),{'Content-Type':'image/png','X-File-Name':'take'+i+'.png'})));
  const base=G.createDocument(true);
  G.remember(base,reference);
  const shared=G.addNode(base,'asset',0,0,{asset:reference});
  const {document:doc,nodes,group}=buildBoard(base,{name:'海岸',shots,format:'landscape',
    video:true,seed:41,referenceId:shared.id},{x:380});
  const [,gen,result]=nodes;
  for(const [i,asset] of [old,latest].entries()){
    const params={...G.settings(doc,gen),seed:gen.seed-1+i};
    G.record(doc,gen,{id:G.uid().replaceAll('-',''),seed:params.seed,image_url:asset.url},params);
  }
  const lock=gen.versions[0];
  result.pinned=lock.id;
  doc.timeline={width:1280,height:720,fps:24,audio:[],
    clips:[{id:G.uid(),kind:'image',name:lock.name,assetId:lock.id,url:lock.url,originNodeId:result.id,
      start:0,duration:2,fit:'cover',fadeIn:.2}],
    captions:[{id:G.uid(),text:'海岸',start:.3,end:1.75,style:'plain',position:'bottom'}]};
  const {id}=await post('projects',{title:'Rewrite QA',document:doc});
  await page.goto('/?project='+id,{waitUntil:'networkidle'});
  return {id,group,nodes,locked:old.url};
}

function checkFork(original,forked,group,prompt){
  const added=forked.groups.at(-1);
  assert.equal(added.name,'暮色副本');
  assert.notEqual(added.id,group.id);
  assert.deepEqual(forked.groups.slice(0,-1),original.groups);
  assert.deepEqual(forked.nodes.slice(0,original.nodes.length),original.nodes);
  assert.deepEqual(forked.edges.slice(0,original.edges.length),original.edges);
  assert.deepEqual(forked.assets,original.assets);
  assert.deepEqual(forked.timeline,original.timeline);
  assert.deepEqual(forked.pending,{});
  const copies=forked.nodes.slice(original.nodes.length);
  assert.equal(copies.length,group.ids.length,'Copy the whole scope, including unchanged shots');
  assert.deepEqual(added.ids,copies.map(n=>n.id));
  assert.equal(new Set(forked.nodes.map(n=>n.id)).size,forked.nodes.length);
  const map=new Map(group.ids.map((id,i)=>[id,added.ids[i]]));
  const outside=new Set();
  const expected=original.edges.filter(e=>map.has(e.to)).map(e=>{
    if(!map.has(e.from))outside.add(e.from);
    return [map.get(e.from)??e.from,map.get(e.to),e.port];
  });
  assert.equal(outside.size,1,'The shared source stays outside both groups');
  const extra=forked.edges.slice(original.edges.length);
  assert.deepEqual(extra.map(e=>[e.from,e.to,e.port]).sort(),expected.sort());
  assert.equal(new Set(forked.edges.map(e=>e.id)).size,forked.edges.length);
  for(const [i,id] of group.ids.entries()){
    const source=original.nodes.find(n=>n.id===id),copy=copies[i];
    const expected={...source,id:copy.id,x:copy.x,y:copy.y};
    if(source.type==='result')expected.shotFamily=source.id;
    if(i===5)expected.prompt=prompt;
    assert.deepEqual(copy,expected,'Preserve original versions, settings and pinned results');
  }
}

(async()=>{
  const baseURL=process.env.YUKII_URL?.replace(/\/$/,'');
  assert.ok(/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(baseURL)&&new URL(baseURL).port!=='7821',
    'Use an isolated local editor');
  const browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-gpu']});
  try{
    const desktop={width:1640,height:1020};
    const page=await browser.newPage({baseURL,viewport:desktop,serviceWorkers:'block'});
    page.setDefaultTimeout(10000);
    const errors=[],jobs=[];
    page.on('pageerror',error=>errors.push(error.message));
    page.on('request',r=>{
      const path=new URL(r.url()).pathname;
      if(r.method()==='POST'&&/^\/api\/(jobs|runs)(\/|$)/.test(path))jobs.push(path);
    });
    const {id,group,nodes,locked}=await fixture(page);
    const texts=nodes.filter(n=>n.type==='text');
    const heading=i=>page.locator('.node[id="'+texts[i].id+'"] h2');
    const dialog=page.locator('#rewriteDialog[open]'),ui=key=>dialog.locator('.rw-'+key);
    const row=i=>dialog.locator('.rw-row[data-id="'+texts[i].id+'"]');
    const prompt=i=>row(i).locator('.rw-prompt');
    const values=()=>ui('prompt').evaluateAll(fields=>fields.map(field=>field.value));
    const dirty=()=>page.evaluate(()=>!window.dispatchEvent(new Event('beforeunload',{cancelable:true})));
    async function save(){
      await page.click('#saved');
      await page.waitForFunction(()=>document.querySelector('#saved').textContent==='本机已保存');
      const reply=await page.request.get('/api/projects/'+id);
      assert.ok(reply.ok());
      const {document:{view,...doc}}=await reply.json();
      return doc;
    }
    async function openGroup(){
      await page.locator('#groups [data-group="'+group.id+'"]').click({button:'right'});
      await page.locator('#menu').getByText('批量改稿',{exact:true}).click();
      await dialog.waitFor();
      assert.equal(await dialog.evaluate(el=>getComputedStyle(el).display),'grid','missing rewrite dialog layout');
      assert.equal(await ui('row').count(),3);
    }
    async function history(before,after){
      await page.click('#undo');
      assert.deepEqual(await save(),before,'One canvas undo must revert the complete edit');
      await page.click('#redo');
      assert.deepEqual(await save(),after);
      await page.reload({waitUntil:'networkidle'});
      assert.deepEqual(await save(),after);
    }
    const initial=await save();
    await heading(0).click();
    await heading(2).click({modifiers:['Shift']});
    await page.click('#selection .rewrite');
    assert.deepEqual(await values(),[shots[0],shots[2]]);
    assert.equal(await dirty(),false);
    await prompt(0).fill('temporary note');
    assert.match(await ui('impact').textContent(),/范围外 1.*锁定 1/);
    assert.equal(await dirty(),true);
    await page.setViewportSize({width:360,height:720});
    assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1&&el.getBoundingClientRect().bottom<=innerHeight+1));
    await ui('cancel').click();
    await dialog.waitFor({state:'hidden'});
    await page.setViewportSize(desktop);
    assert.equal(await dirty(),false);
    assert.deepEqual(await save(),initial);
    assert.ok(await page.isDisabled('#undo'));
    await page.keyboard.press('Escape');

    await openGroup();
    assert.deepEqual(await values(),shots);
    assert.equal(await row(0).locator('img').first().getAttribute('src'),locked);
    await prompt(2).fill('   ');
    assert.ok(await ui('apply').isDisabled()&&await ui('review').isDisabled());
    await prompt(2).fill('Beacon [fog]');
    await row(2).locator('.rw-original').click();
    assert.equal(await row(2).locator('.rw-source').innerText(),shots[2]);
    await row(1).locator('.rw-check').uncheck();
    await ui('find').fill('[fog]');
    await ui('replace').fill('$& $1');
    await ui('replace-all').click();
    const literal=['Pier $& $1 $& $1',shots[1],'Beacon $& $1'];
    assert.deepEqual(await values(),literal,'Literal brackets, dollar signs and repeated matches');
    await ui('style').fill('ink wash');
    await ui('append').click();
    const changed=literal.map((text,i)=>i===1?text:text+', ink wash');
    assert.deepEqual(await values(),changed);
    await ui('undo').click();
    assert.deepEqual(await values(),literal);
    await ui('redo').click();
    assert.deepEqual(await values(),changed);
    assert.match(await ui('impact').textContent(),/图片 2.*视频 1.*锁定 1/);
    assert.equal(await dirty(),true);
    await ui('review').click();
    const review=page.locator('#runPlan[open]');
    await review.waitFor();
    assert.ok(await dialog.isHidden());
    // The first still is pinned, so its video is unaffected. Only the third
    // video follows an edited result. The second shot was never edited.
    const targets=[nodes[1].id,nodes[11].id,nodes[13].id];
    const planIds=selector=>review.locator(selector).evaluateAll(rows=>rows.map(row=>row.dataset.id));
    assert.deepEqual(await planIds('.rp-target'),targets);
    assert.deepEqual(await planIds('.rp-step[data-run=true]'),targets);
    assert.deepEqual(jobs,[]);
    await review.locator('.rp-cancel').click();
    assert.equal(await dirty(),false);
    const updated=structuredClone(initial);
    for(const [i,text] of texts.entries())updated.nodes.find(n=>n.id===text.id).prompt=changed[i];
    assert.deepEqual(await save(),updated);
    await history(initial,updated);

    await openGroup();
    assert.deepEqual(await values(),changed);
    const alternative='Cove after sunset';
    await prompt(1).fill(alternative);
    await ui('fork').check();
    assert.match(await ui('warning').textContent(),/3 条外部入线/);
    assert.match(await ui('warning').textContent(),/共享的上游/);
    await ui('name').fill('暮色副本');
    await ui('apply').click();
    await dialog.waitFor({state:'hidden'});
    assert.ok(await review.isHidden());
    const forked=await save();
    checkFork(updated,forked,group,alternative);
    await history(updated,forked);
    assert.deepEqual(jobs,[],'A rewrite or preflight must not start any inference');
    assert.deepEqual(errors,[]);
    console.log('PASS storyboard rewrites, scope, literal edits, locked version, preflight, fork and history');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
