/** Canvas script intake and preflight in a disposable, model-free editor. */
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const {png}=require('./svd-queue.cjs');

function checkBoard(before,doc,{name,lines,style,seed,size,videoSize,reference}){
  const group=doc.groups.at(-1);
  assert.equal(group.name,name);
  assert.deepEqual(doc.groups.slice(0,-1),before.groups);
  assert.deepEqual(doc.nodes.slice(0,before.nodes.length),before.nodes);
  assert.deepEqual(doc.edges.slice(0,before.edges.length),before.edges);
  assert.deepEqual(doc.assets,before.assets);
  assert.deepEqual(doc.pending,{});
  const nodes=doc.nodes.slice(before.nodes.length);
  const width=videoSize?5:3;
  assert.equal(nodes.length,lines.length*width);
  assert.deepEqual(group.ids,nodes.map(n=>n.id));
  assert.equal(new Set(doc.nodes.map(n=>n.id)).size,doc.nodes.length);
  const edges=[],targets=[],outputs=[],steps=[];
  for(const [i,line] of lines.entries()){
    const row=nodes.slice(i*width,(i+1)*width);
    const [text,image,result,motion,take]=row;
    assert.deepEqual(row.map(n=>n.type),videoSize?['text','gen','result','gen','result']:['text','gen','result']);
    assert.equal(text.prompt,style?line+', '+style:line);
    assert.equal(image.size,size);
    assert.ok(!image.video);
    for(const gen of [image,motion].filter(Boolean)){
      assert.deepEqual(gen.versions,[]);
      assert.equal(gen.seed,seed+i);
      steps.push(gen.id);
    }
    edges.push([text.id,image.id,'text'],[image.id,result.id,'result']);
    if(reference)edges.push([reference,image.id,'image']);
    if(videoSize){
      assert.equal(motion.video,true);
      assert.equal(motion.video_size??'1024x576',videoSize);
      edges.push([result.id,motion.id,'image'],[motion.id,take.id,'result']);
    }
    outputs.push((take||result).id);
    targets.push((motion||image).id);
  }
  assert.deepEqual(doc.edges.slice(before.edges.length).map(e=>[e.from,e.to,e.port]).sort(),edges.sort());
  return {group,targets,outputs,steps};
}

(async()=>{
  const baseURL=process.env.YUKII_URL?.replace(/\/$/,'');
  assert.ok(/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(baseURL)&&new URL(baseURL).port!=='7821',
    'Use an isolated local editor with no models');
  const browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-gpu']});
  try{
    const {createDocument}=await import('../web/graph.js');
    const page=await browser.newPage({baseURL,viewport:{width:1620,height:1000},serviceWorkers:'block'});
    page.setDefaultTimeout(10000);
    const errors=[],requests=[];
    page.on('pageerror',err=>errors.push(err.message));
    page.on('request',r=>{
      const path=new URL(r.url()).pathname;
      if(r.method()==='POST'&&/^\/api\/(jobs|runs)(\/|$)/.test(path))requests.push(path);
    });
    const created=await page.request.post('/api/projects',{data:{title:'Storyboard QA',document:createDocument(true)}});
    assert.equal(created.status(),201,await created.text());
    const {id}=await created.json();
    const dialog=page.locator('#storyboard[open]');
    const ui=key=>dialog.locator('.sb-'+key);
    const menu=label=>page.locator('#menu').getByText(label,{exact:true}).click();
    async function save(project=id){
      await page.click('#saved');
      await page.waitForFunction(()=>document.querySelector('#saved').textContent==='本机已保存');
      const response=await page.request.get('/api/projects/'+project);
      assert.ok(response.ok());
      const {document:{view,...doc}}=await response.json();
      return doc;
    }
    async function open(){
      await page.click('#create');
      await menu('脚本分镜');
      await dialog.waitFor();
    }
    async function close(key){
      await ui(key).click();
      await dialog.waitFor({state:'hidden'});
    }
    async function selected(board){
      const ids=await page.locator('.node.selected').evaluateAll(nodes=>nodes.map(n=>n.id));
      assert.deepEqual(ids.sort(),[...board.outputs].sort());
    }
    async function preflight(board){
      await selected(board);
      await page.click('#selection .run-selection');
      const plan=page.locator('#runPlan[open]');
      await plan.waitFor();
      const ids=cls=>plan.locator(cls).evaluateAll(nodes=>nodes.map(n=>n.dataset.id));
      assert.deepEqual(await ids('.rp-target'),board.targets);
      assert.deepEqual(await ids('.rp-step[data-run=true]'),board.steps);
      assert.match(await plan.locator('.rp-error').first().innerText(),/模型|剪辑版/);
      assert.ok(await plan.locator('.rp-start').isDisabled());
      assert.ok(await plan.locator('.rp-background').isDisabled());
      await plan.locator('.rp-cancel').click();
    }
    await page.goto('/?project='+id,{waitUntil:'networkidle'});
    const empty=await save();
    const protectedDraft=()=>page.evaluate(()=>
      !window.dispatchEvent(new Event('beforeunload',{cancelable:true})));
    await open();
    assert.equal(await protectedDraft(),false);
    await ui('lines').fill(Array(25).fill('test shot').join('\n'));
    assert.ok(await ui('apply').isDisabled());
    assert.match(await ui('error').textContent(),/24/);
    await ui('lines').fill('first\nsecond');
    assert.equal(await protectedDraft(),true);
    await ui('seed').fill('2147483647');
    assert.ok(await ui('apply').isDisabled());
    await close('cancel');
    assert.equal(await protectedDraft(),false);
    assert.deepEqual(await save(),empty);
    assert.ok(await page.isDisabled('#undo'));

    const lines=['Harbor at dawn','A lantern on the pier','First snow'];
    const style='soft overcast, 35 mm';
    await open();
    assert.ok(!await ui('video').isChecked());
    await ui('lines').fill('  '+lines[0]+'  \n \n'+lines.slice(1).join('\n')+'\n');
    await ui('name').fill('远岸');
    await ui('style').fill(style);
    await ui('seed').fill('17');
    assert.equal(await ui('row').count(),3);
    await close('apply');
    const first=await save();
    const stills=checkBoard(empty,first,{name:'远岸',lines,style,seed:17,size:'768x512'});
    assert.equal(first.timeline,null);
    await preflight(stills);
    await page.click('#undo');
    assert.deepEqual(await save(),empty);
    await page.click('#redo');
    assert.deepEqual(await save(),first);

    await page.setInputFiles('#file',{name:'reference.png',mimeType:'image/png',buffer:png});
    const ref=page.locator('.reference.selected');
    await ref.waitFor();
    const reference=await ref.getAttribute('id'),withImage=await save();
    const srt={name:'试片.SRT',mimeType:'application/x-subrip',buffer:Buffer.from(
      '\uFEFF1\r\n00:00:00,125 --> 00:00:01,250\r\n海风\r\nA breeze\r\n\r\n'+
      '2\r\n00:00:01,510 --> 00:00:02,875\r\n灯塔\r\n','utf16le')};
    await open();
    assert.ok(await ui('reference').isChecked());
    await ui('file').setInputFiles(srt);
    await ui('row').nth(1).waitFor();
    assert.match(await ui('lines').inputValue(),/海风.*A breeze\n灯塔/);
    assert.ok(!await ui('write').isChecked());
    await ui('write').check();
    await ui('lines').fill('only one description');
    assert.ok(!await ui('write').isChecked()&&await ui('write').isDisabled());
    const prompts=['High waves','White lighthouse'];
    await ui('lines').fill(prompts.join('\n'));
    await ui('write').check();
    await ui('name').fill('海岬');
    await ui('format').selectOption('portrait');
    await ui('style').fill('blue hour');
    await ui('seed').fill('2147483646');
    await ui('video').check();
    assert.match(await ui('summary').innerText(),/2 镜.*10 个节点.*4 次推理/);
    assert.deepEqual(await ui('shot-seed').allTextContents(),['种子 2147483646','种子 2147483647']);
    await page.setViewportSize({width:360,height:720});
    assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1&&el.getBoundingClientRect().bottom<=innerHeight+1));
    await page.setViewportSize({width:1620,height:1000});
    await close('apply');
    const second=await save();
    const shots=checkBoard(withImage,second,{name:'海岬',lines:prompts,style:'blue hour',seed:2147483646,
      size:'512x768',videoSize:'576x1024',reference});
    const {width,height,fps,clips,audio,captions}=second.timeline;
    assert.deepEqual([width,height,fps],[720,1280,24]);
    assert.deepEqual([clips,audio],[[],[]]);
    assert.deepEqual(captions.map(c=>[c.start,c.end,c.text]),[[.125,1.25,'海风\nA breeze'],[1.51,2.875,'灯塔']]);
    await selected(shots);
    await page.click('#undo');
    assert.deepEqual(await save(),withImage,'Undo must remove the whole board and only the newly inserted cues');
    await page.click('#redo');
    assert.deepEqual(await save(),second);
    await page.reload({waitUntil:'networkidle'});
    assert.deepEqual(await save(),second);
    await page.locator('#groups [data-group="'+shots.group.id+'"]').click({button:'right'});
    await menu('仅用末端结果粗剪');
    assert.ok(await page.locator('#roughcut[open]').isHidden());
    assert.match(await page.textContent('#notice'),/第 1 个末端结果/);
    await page.locator('#groups [data-group="'+shots.group.id+'"]').click({button:'right'});
    await menu('选择末端结果');
    await preflight(shots);

    // A later file may supply new prompts without replacing the caption track.
    await page.click('#story');
    await ui('lines').fill('first draft');
    await ui('captions').click();
    assert.equal(await ui('row').count(),2);
    await ui('undo').click();
    assert.equal(await ui('lines').inputValue(),'first draft');
    await ui('file').setInputFiles({name:'other.srt',mimeType:srt.mimeType,
      buffer:Buffer.from('1\n00:00:00,000 --> 00:00:03,000\nReplacement')});
    await page.waitForFunction(()=>document.querySelector('#storyboard .sb-lines')?.value==='Replacement');
    assert.ok(await ui('write').isDisabled());
    await close('apply');
    const third=await save();
    assert.deepEqual(third.timeline,second.timeline);
    assert.equal(third.groups.length,3);
    await page.click('#undo');
    assert.deepEqual(await save(),second);

    // The 24-shot cap applies to the selected interval, not the SRT file.
    const script=Array.from({length:30},(_,i)=>{
      const t='00:00:'+String(i).padStart(2,'0');
      return [i+1,t+',125 --> '+t+',750','Caption '+(i+1)].join('\n');
    }).join('\n\n');
    async function lastSix(moveEndFirst){
      await open();
      await ui('file').setInputFiles({name:'long.srt',mimeType:srt.mimeType,buffer:Buffer.from(script)});
      await ui('row').nth(23).waitFor({state:'attached'});
      assert.equal(await ui('first').inputValue(),'0');
      assert.equal(await ui('last').inputValue(),'23');
      if(moveEndFirst){
        await ui('last').selectOption({value:'29'});
        assert.equal(await ui('first').inputValue(),'6');
      }
      await ui('first').selectOption({value:'24'});
      assert.equal(await ui('last').inputValue(),'29');
      assert.equal(await ui('row').count(),6);
      assert.match(await ui('origin').innerText(),/25.*30.*30/);
      assert.match(await ui('time').first().textContent(),/00:24\.125.*00:24\.750/);
      assert.match(await ui('time').last().textContent(),/00:29\.125.*00:29\.750/);
    }
    await lastSix(true);
    assert.ok(await ui('write').isDisabled());
    await close('apply');
    assert.deepEqual((await save()).timeline,second.timeline);

    const fresh=await page.request.post('/api/projects',{data:{title:'Later cues',document:createDocument(true)}});
    assert.equal(fresh.status(),201,await fresh.text());
    const other=(await fresh.json()).id;
    await page.goto('/?project='+other,{waitUntil:'networkidle'});
    await lastSix(false);
    const draft='  handwritten idea\n\nunfinished scene  ';
    await ui('lines').fill(draft);
    await ui('first').selectOption({value:'25'});
    const afterSwitch=await ui('lines').inputValue();
    await ui('undo').click();
    assert.equal(await ui('lines').inputValue(),draft,'Preserve even unpaired lines and whitespace');
    assert.ok(await ui('write').isDisabled());
    await ui('redo').click();
    assert.equal(await ui('lines').inputValue(),afterSwitch);
    assert.equal(await ui('first').inputValue(),'25');
    await ui('undo').click();
    const manual=Array.from({length:6},(_,i)=>'Manual scene '+(i+25));
    await ui('lines').fill(manual.join('\n'));
    assert.ok(await ui('redo').isHidden());
    await ui('write').check();
    await ui('first').selectOption({value:'25'});
    assert.ok(!await ui('write').isChecked(),'A different range needs an explicit write choice');
    assert.equal(await ui('lines').inputValue(),manual.slice(1).join('\n'));
    await ui('undo').click();
    assert.equal(await ui('lines').inputValue(),manual.join('\n'));
    assert.equal(await ui('first').inputValue(),'24');
    assert.equal(await ui('last').inputValue(),'29');
    assert.ok(await ui('write').isChecked());
    await ui('undo').click();
    assert.equal(await ui('first').inputValue(),'0');
    await ui('redo').click();
    assert.equal(await ui('lines').inputValue(),manual.join('\n'));
    assert.equal(await ui('first').inputValue(),'24');
    assert.ok(await ui('write').isChecked());
    await close('apply');
    const ranged=await save(other);
    assert.deepEqual(ranged.nodes.filter(n=>n.type==='text').map(n=>n.prompt),manual);
    assert.deepEqual(ranged.timeline.captions.map(c=>[c.start,c.end,c.text]),
      manual.map((_,i)=>[24.125+i,24.75+i,'Caption '+(25+i)]));
    await page.click('#undo');
    assert.deepEqual(await save(other),empty);

    // Appending a storyboard to an existing edit should leave the cut and
    // this tab's zoom, selected shot and playhead alone, even on undo/redo.
    const doc=createDocument(true),asset=withImage.assets[0];
    doc.assets=[asset];
    doc.timeline={width:1280,height:720,fps:24,audio:[],clips:['a','b'].map(id=>({
      id,kind:'image',name:asset.name,url:asset.url,assetId:asset.id,start:0,duration:2,
    }))};
    const cut=await page.request.post('/api/projects',{data:{title:'Existing cut',document:doc}});
    assert.equal(cut.status(),201,await cut.text());
    const cutId=(await cut.json()).id;
    await page.goto('/?project='+cutId+'&timeline=1',{waitUntil:'networkidle'});
    const clip=page.locator('.tl-clip[data-id="b"]');
    await clip.click();
    await page.click('[data-action=zoomIn]');
    const position=async()=>[
      await page.locator('.tl-counter').innerText(),await clip.getAttribute('aria-pressed'),
      await clip.evaluate(el=>el.style.width)
    ];
    const edit=await position();
    assert.equal(edit[1],'true');
    assert.match(edit[0],/^[5-9]\d \/ 96 帧/);
    const original=await save(cutId);
    await page.click('#story');
    await ui('file').setInputFiles(srt);
    await ui('row').nth(1).waitFor();
    await ui('write').check();
    await close('apply');
    const scripted=await save(cutId);
    const {captions:added,...preserved}=scripted.timeline;
    assert.deepEqual(preserved,original.timeline);
    const cueData=({id,...cue})=>cue;
    assert.deepEqual(added.map(cueData),captions.map(cueData));
    assert.deepEqual(await position(),edit);
    for(const [action,expected] of [['undo',original],['redo',scripted]]){
      await page.click('#'+action);
      assert.deepEqual(await save(cutId),expected);
      assert.deepEqual(await position(),edit);
    }
    assert.deepEqual(requests,[],'Inserting and checking a storyboard must not submit jobs');
    assert.deepEqual(errors,[]);
    console.log('PASS script/SRT storyboards, cue ranges, shared reference, selection, preflight, undo and persistence');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
