/** Run with tools/smoke_studio.py --story [--revise | --fork]. All generated pixels are diagnostic noise. */
const assert=require('node:assert/strict');
const {writeFile}=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');

const {YUKII_URL:baseURL,YUKII_PROJECT:id,YUKII_FILM_BUNDLE:bundle,YUKII_CAPTURE:capture}=process.env;
const project='/api/projects/'+id;
const revise=process.env.YUKII_CPU_REVISE==='1';
const fork=process.env.YUKII_CPU_FORK==='1';

(async()=>{
  assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(baseURL)&&new URL(baseURL).port!=='7821');
  assert.match(id||'',/^[a-f0-9]{32}$/);
  assert.ok(path.isAbsolute(capture)&&bundle===path.join(capture,'film.yukii.zip'));
  const browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-gpu']});
  try{
    const page=await browser.newPage({baseURL,viewport:{width:1720,height:1040},serviceWorkers:'block'});
    page.setDefaultTimeout(15000);
    const errors=[],requests=[];
    page.on('pageerror',err=>errors.push(err.message));
    page.on('request',request=>{
      const route=new URL(request.url()).pathname;
      if(request.method()==='POST'&&/^\/api\/(jobs|runs)(\/|$)/.test(route))requests.push(route);
    });
    const get=async route=>{
      const response=await page.request.get(route);
      assert.ok(response.ok(),await response.text());
      return response.json();
    };
    const save=async()=>{
      await page.click('#saved');
      await page.waitForFunction(()=>document.querySelector('#saved').textContent==='本机已保存');
      return get(project);
    };
    const screenshot=name=>page.screenshot({path:path.join(capture,name+'.png')});
    const data=await get(project);
    assert.deepEqual(data.document.nodes,[]);
    await page.goto('/?project='+id,{waitUntil:'networkidle'});
    await page.click('#story');
    const dialog=page.locator('#storyboard[open]');
    const ui=key=>dialog.locator('.sb-'+key);
    await ui('file').setInputFiles({name:'two.srt',mimeType:'application/x-subrip',buffer:Buffer.from(
      '1\n00:00:00,250 --> 00:00:01,750\nMorning\n\n2\n00:00:02,250 --> 00:00:03,750\nEvening\n')});
    await ui('row').nth(1).waitFor();
    assert.equal(await ui('lines').inputValue(),'Morning\nEvening');
    // Keep SRT text independent of the tiny image tokenizer's two-word vocabulary.
    await ui('lines').fill('a b\nb a');
    await ui('name').fill('CPU storyboard');
    await ui('seed').fill('41');
    await ui('style').fill('');
    await ui('format').selectOption('landscape');
    await ui('write').check();
    await ui('video').check();
    await ui('apply').click();
    await dialog.waitFor({state:'hidden'});
    await page.click('#fit');
    const steps=page.locator('.node.gen [data-ui=steps]');
    assert.equal(await steps.count(),4);
    for(let i=0;i<4;i++){
      assert.equal(await steps.nth(i).inputValue(),i%2?'25':'4');
      await steps.nth(i).fill('2');
    }
    const board=await save();
    const {nodes,groups,timeline}=board.document;
    assert.equal(nodes.length,10);
    assert.deepEqual(groups[0].ids,nodes.map(n=>n.id));
    assert.deepEqual(timeline.captions.map(c=>[c.text,c.start,c.end]),
      [['Morning',.25,1.75],['Evening',2.25,3.75]]);
    assert.deepEqual(timeline.clips,[]);
    const generators=nodes.filter(n=>n.type==='gen');
    assert.deepEqual(generators.map(n=>[n.seed,n.steps]),[[41,2],[41,2],[42,2],[42,2]]);
    assert.ok(generators.every(n=>n.model));
    // The UI presets start at 512. Use the ordinary project API for the
    // same 256px CPU fixture size used by the pause-and-resume smoke test.
    for(const node of generators.filter(n=>!n.video)){
      assert.equal(node.size,'768x512');
      node.size='256x256';
    }
    const update=await page.request.put(project,{data:board});
    assert.equal(update.status(),200,await update.text());
    await page.reload({waitUntil:'networkidle'});
    await page.click('#fit');
    await page.locator('#groups [data-group="'+groups[0].id+'"]').click({button:'right'});
    await page.locator('#menu').getByText('选择末端结果',{exact:true}).click();
    const outputs=[nodes[4].id,nodes[9].id];
    assert.deepEqual(await page.locator('.node.selected').evaluateAll(cards=>cards.map(c=>c.id)),outputs);
    await page.click('#selection .run-selection');
    const plan=page.locator('#runPlan[open]');
    await plan.waitFor();
    assert.deepEqual(await plan.locator('.rp-error').allTextContents(),[]);
    assert.deepEqual(await plan.locator('.rp-step[data-run=true]').evaluateAll(rows=>rows.map(r=>r.dataset.id)),
      generators.map(n=>n.id));
    assert.deepEqual(requests,[]);
    await screenshot('story');
    await plan.locator('.rp-start').click();
    await page.locator('#branchProgress').waitFor();
    await page.locator('#branchProgress').waitFor({state:'hidden',timeout:180000});
    const {jobs}=await get('/api/jobs');
    assert.deepEqual(jobs.sort((a,b)=>a.created_at-b.created_at).map(j=>[j.mode,j.seed,j.status,j.steps]),
      [['txt2img',41,'done',2],['img2vid',41,'done',2],['txt2img',42,'done',2],['img2vid',42,'done',2]]);
    assert.deepEqual(jobs.filter(j=>j.video_url).map(j=>[j.frames,j.fps]),[[14,7],[14,7]]);
    const doc=(await save()).document;
    const takes=doc.nodes.filter(n=>n.type==='gen').map(n=>{
      assert.equal(n.versions.length,1);
      return n.versions[0];
    });
    assert.deepEqual(takes.map(v=>v.id),jobs.map(j=>j.id));
    for(const i of [0,2]){
      assert.deepEqual([jobs[i].width,jobs[i].height],[256,256]);
      assert.equal(takes[i].params.prompt,i?'b a':'a b');
      assert.equal(takes[i+1].params.url,takes[i].url);
    }
    await page.waitForFunction(ids=>ids.every(id=>{
      const video=document.getElementById(id)?.querySelector('video');
      return video?.readyState>=2&&video.videoWidth===32&&video.videoHeight===16;
    }),outputs);
    // Rehearse a shorter edit from the canvas, then discard it. The normal
    // batch cut below must still use the original 2 + 2 second video takes.
    await page.click('#selection .roughcut');
    await page.check('.rc-motion-fit');
    await page.selectOption('.rc-transition','wipeleft');
    await page.click('.rc-motion-preview');
    const player=page.locator('#retimePlayer[open]');
    await player.locator('.rp-jump').selectOption('54');
    assert.equal(await player.locator('.rp-index').textContent(),'55 / 90 帧');
    assert.ok(await player.locator('.tl-caption-overlay').isVisible());
    assert.match(await player.locator('.rp-label').textContent(),/Evening/);
    await screenshot('preview');
    await page.keyboard.press('Escape');
    await player.waitFor({state:'hidden'});
    assert.ok(await page.locator('#timeline').isHidden());
    await page.click('.rc-cancel');
    assert.deepEqual((await save()).document.timeline,timeline);
    await page.click('#selection .batch-cut');
    await page.waitForFunction(()=>document.querySelector('#clipCount').textContent==='2');
    await page.click('#timeline [data-action=export]');
    await page.waitForSelector('.tl-download:visible',{timeout:90000});
    const movie=await page.getAttribute('.tl-download','href');
    await page.click('#fit');
    const final=await save(),edit=final.document.timeline;
    assert.deepEqual([edit.width,edit.height,edit.fps],[1280,720,24]);
    assert.deepEqual(edit.captions,timeline.captions);
    assert.deepEqual(edit.clips.map(c=>[c.originNodeId,c.url,c.duration]),
      outputs.map((key,i)=>[key,jobs[i*2+1].video_url,2]));
    assert.equal(final.document.exports[0].url,movie);
    assert.deepEqual(final.document.exports[0].sequence,edit);
    await screenshot('finished');
    const archive=await page.request.get(project+'/bundle?version='+final.version);
    assert.equal(archive.status(),200);
    await writeFile(bundle,await archive.body(),{flag:'wx'});
    assert.deepEqual(requests,Array(4).fill('/api/jobs'));
    if(revise){
      const original=await (await page.request.get(movie)).body();
      assert.ok(original.length>0);
      await page.locator('#groups [data-group="'+groups[0].id+'"]').click({button:'right'});
      await page.locator('#menu').getByText('批量改稿',{exact:true}).click();
      const rewrite=page.locator('#rewriteDialog[open]');
      const drafts=rewrite.locator('.rw-prompt');
      await rewrite.waitFor();
      assert.equal(await drafts.count(),2);
      assert.equal(await drafts.nth(1).inputValue(),'b a');
      const prompt='b b a';
      await drafts.nth(1).fill(prompt);
      if(fork){
        await rewrite.locator('.rw-fork').check();
        await rewrite.locator('.rw-name').fill('CPU revision');
      }
      await screenshot('rewrite');
      await rewrite.locator('.rw-review').click();
      await plan.waitFor();
      assert.deepEqual(await plan.locator('.rp-error').allTextContents(),[]);
      const planned=await plan.locator('.rp-step[data-run=true]').evaluateAll(rows=>rows.map(r=>r.dataset.id));
      if(fork){
        assert.equal(planned.length,2);
        assert.ok(planned.every(id=>!groups[0].ids.includes(id)));
      }else assert.deepEqual(planned,[nodes[6].id,nodes[8].id]);
      assert.equal(requests.length,4,'Review must not automatically start inference');
      await screenshot('rewrite-plan');
      await plan.locator('.rp-start').click();
      await page.locator('#branchProgress').waitFor();
      await page.locator('#branchProgress').waitFor({state:'hidden',timeout:150000});
      const revised=(await save()).document;
      assert.deepEqual(revised.pending,{});
      assert.deepEqual(revised.timeline,edit);
      assert.deepEqual(revised.exports,final.document.exports);
      assert.deepEqual(await (await page.request.get(movie)).body(),original);
      const target=revised.groups.at(-1);
      const branch=target.ids.map(id=>revised.nodes.find(n=>n.id===id));
      assert.deepEqual(planned,[branch[6].id,branch[8].id]);
      if(fork){
        assert.equal(revised.groups.length,2);
        assert.equal(revised.nodes.length,20);
        assert.equal(revised.edges.length,16);
        assert.deepEqual(revised.groups[0],groups[0]);
        assert.deepEqual(revised.nodes.slice(0,10),final.document.nodes);
        assert.deepEqual(revised.edges.slice(0,8),doc.edges);
        for(const i of [2,4,7,9])assert.equal(branch[i].shotFamily,nodes[i].id);
      }else{
        assert.deepEqual(revised.nodes.slice(0,5),final.document.nodes.slice(0,5));
        assert.deepEqual(revised.groups,groups);
        assert.deepEqual(revised.edges,doc.edges);
      }
      assert.equal(branch[5].prompt,prompt);
      for(const i of [6,8]){
        assert.equal(branch[i].versions.length,2);
        assert.deepEqual(branch[i].versions[0],final.document.nodes[i].versions[0]);
      }
      const still=branch[6].versions[1],take=branch[8].versions[1];
      assert.equal(still.params.prompt,prompt);
      assert.equal(take.params.url,still.url);
      const extra=(await get('/api/jobs')).jobs.filter(job=>!jobs.some(j=>j.id===job.id));
      assert.deepEqual(extra.sort((a,b)=>a.created_at-b.created_at).map(j=>[j.id,j.mode,j.seed,j.status,j.steps]),
        [[still.id,'txt2img',42,'done',2],[take.id,'img2vid',42,'done',2]]);
      assert.deepEqual([extra[1].frames,extra[1].fps],[14,7]);

      if(fork){
        await page.click('#fit');
        await page.locator('#groups [data-group="'+target.id+'"]').click({button:'right'});
        await page.locator('#menu').getByText('切换镜头组',{exact:true}).click();
      }else await page.click('#timeline [data-action=conform]');
      const conform=page.locator('#conform[open]');
      await conform.waitFor();
      const selected=conform.locator('.cf-row:has(.cf-check:checked)');
      assert.equal(await selected.count(),1);
      assert.equal(await selected.getAttribute('data-key'),'clips:1');
      if(fork){
        assert.equal(await conform.locator('.cf-branch-name').textContent(),'CPU revision');
        assert.equal(await conform.locator('.cf-same-take').count(),1);
        await selected.locator('.cf-preview').click();
        await conform.locator('.cf-batch').click();
        await conform.locator('.cf-apply:enabled').waitFor();
      }
      await screenshot('sync');
      await conform.locator('.cf-apply').click();
      await conform.waitFor({state:'hidden'});
      const synced=(await save()).document.timeline;
      const expected=structuredClone(edit);
      Object.assign(expected.clips[1],{url:take.url,assetId:take.id,name:synced.clips[1].name});
      if(fork)expected.clips[1].originNodeId=branch[9].id;
      assert.deepEqual(synced,expected);
      await page.click('#undo');
      assert.deepEqual((await save()).document.timeline,edit);
      await page.click('#redo');
      await page.locator('.tl-caption').nth(1).click();
      await page.click('#timeline [data-action=export]');
      await page.waitForFunction(previous=>{
        const link=document.querySelector('.tl-download');
        return link?.offsetWidth&&link.getAttribute('href')&&link.getAttribute('href')!==previous;
      },movie,{timeout:90000});
      const revision=await save();
      assert.deepEqual(revision.document.timeline,synced);
      assert.deepEqual(revision.document.exports.map(v=>v.sequence),[synced,edit]);
      assert.equal(revision.document.exports[1].url,movie);
      assert.notEqual(revision.document.exports[0].url,movie);
      assert.deepEqual(await (await page.request.get(movie)).body(),original);
      assert.deepEqual(requests,Array(6).fill('/api/jobs'));
      const full=await page.request.get(project+'/bundle?version='+revision.version);
      assert.equal(full.status(),200);
      await writeFile(path.join(capture,'revision.yukii.zip'),await full.body(),{flag:'wx'});
      await screenshot('revision');
      console.log('PASS CPU rewrite:',fork?'fork and switch':'sync','second shot only, undo/redo, two export histories');
    }
    assert.deepEqual(errors,[]);
    console.log('PASS CPU storyboard: SRT, ordered selection, two local image-to-video branches, timeline and export');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
