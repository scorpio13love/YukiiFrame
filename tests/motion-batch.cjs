/** Real asset upload and project persistence, simulated SVD queue. Use tools/test_browser.py. */
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const baseURL=process.env.YUKII_URL;
const seed=2**31-1;
const endpoint='/api/jobs/motion';
const {png,complete,queue}=require('./svd-queue.cjs');

(async()=>{
  assert(baseURL&&['127.0.0.1','localhost'].includes(new URL(baseURL).hostname)&&new URL(baseURL).port!=='7821',
    'Use the isolated YUKII_URL from tools/test_browser.py');
  const browser=await chromium.launch({channel:'chrome',headless:true,args:[
    '--disable-gpu','--disable-accelerated-video-decode','--disable-accelerated-video-encode'
  ]});
  try{
    const page=await browser.newPage({baseURL,viewport:{width:1680,height:1040},serviceWorkers:'block'});
    page.setDefaultTimeout(10000);
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    const mock=await queue(page,errors,endpoint,(data,i)=>({
      frames:14,motion_bucket_id:127,noise_aug_strength:.02,[data.axis]:data.values[i]
    }));
    await page.goto('/',{waitUntil:'networkidle'});
    await page.fill('#title','运动试拍 · 浏览器回归');
    await page.setInputFiles('#file',{name:'首帧.png',mimeType:'image/png',buffer:png});
    await page.locator('.reference').getByRole('button',{name:'图生视频',exact:true}).click();
    const gen=page.locator('.node.gen').last(),id=await gen.getAttribute('id');
    const field=key=>gen.locator('[data-ui="'+key+'"]');
    const segments=field('segments'),run=gen.locator('.run-motion');
    const input=await field('sourceImage').getAttribute('src');
    assert.match(input,/^\/api\/assets\/[a-f0-9]{64}$/);
    await segments.selectOption('3');
    await field('fps').selectOption('5');
    await field('image_fit').selectOption('contain');
    await field('seed').fill(String(seed));
    const project=new URL(page.url()).searchParams.get('project');
    assert.match(project,/^[a-f0-9]{32}$/);
    async function save(){
      await page.click('#saved');
      await page.waitForFunction(()=>document.getElementById('saved').textContent==='本机已保存');
      assert.equal(new URL(page.url()).searchParams.get('project'),project);
      const response=await page.request.get('/api/projects/'+project);
      assert.ok(response.ok());
      const {document:doc}=await response.json();
      const node=doc.nodes.find(n=>n.id===id);
      assert.equal(node.segments,3);
      assert.equal(node.seed,seed);
      assert.equal(await segments.inputValue(),'3');
      assert.equal(await field('seed').inputValue(),String(seed));
      return {pending:doc.pending,versions:node.versions,assets:doc.assets};
    }
    const dialog=page.locator('dialog.motion-takes[open]');
    const value=i=>dialog.locator('.mt-value').nth(i);
    const launch=dialog.locator('.mt-submit');
    await run.click();
    assert.equal(await dialog.locator('.mt-source').getAttribute('src'),input);
    assert.equal(await dialog.locator('.svd-contain').count(),1);
    assert.equal(await dialog.locator('.mt-value').count(),3);
    await value(0).fill('127');
    await launch.click();
    assert.match(await dialog.locator('.mt-error').innerText(),/重复/);
    assert.equal(mock.groups.length,0);

    // Lose the POST response and recover an out-of-order subset with a missing middle take.
    mock.loseNext=true;
    mock.receipt=jobs=>[jobs[2],jobs[0]];
    await value(0).fill('50');
    await value(2).fill('210');
    await launch.click();
    await page.locator('.result .versions').waitFor();
    await run.waitFor();
    const {payload,jobs}=mock.groups[0];
    assert.deepEqual(mock.receipts,[payload.submission_id]);
    assert.deepEqual(payload.values,[50,127,210]);
    assert.equal(payload.axis,'motion_bucket_id');
    assert.equal(payload.count,3);
    assert.equal(payload.seed,seed);
    assert.equal(payload.image_fit,'contain');
    assert.equal(payload.fps,5);
    assert.equal(payload.image,input);
    assert(!Object.hasOwn(payload,'segments'));
    assert(!Object.hasOwn(payload,'url'));
    const first=await save();
    assert.deepEqual(first.pending,{});
    assert.deepEqual(first.versions.map(v=>v.id),[jobs[0].id,jobs[2].id]);
    assert.deepEqual(first.versions.map(v=>v.params.motion_bucket_id),[50,210]);
    assert.match(await gen.locator('.jobnote').textContent(),/当前设置与最新版不同/);
    assert(first.versions.every(v=>v.params.seed===seed&&!v.params.segments&&v.params.url===input));
    assert.equal(await field('motion_bucket_id').inputValue(),'127');
    await page.click('.result .compare');
    assert.equal(await page.locator('#mediaCompare .mc-frame').count(),2);
    assert.equal(await page.locator('#mediaCompare .mc-append').count(),2);
    await page.click('#mediaCompare .mc-close');
    await page.click('.result .versions');
    await page.click('.vp-card[data-id="'+jobs[0].id+'"] .vp-select');
    await page.click('.vp-motion-apply');
    assert.equal(await field('motion_bucket_id').inputValue(),'50');
    assert.equal(await segments.inputValue(),'3');
    assert.equal(await field('image_fit').inputValue(),'contain');
    await page.click('#undo');
    assert.equal(await field('motion_bucket_id').inputValue(),'127');

    // Refresh mid-batch. Keep the completed take without changing the next seed.
    await run.click();
    await dialog.locator('[data-count="2"]').click();
    await dialog.locator('[data-axis="seed"]').click();
    await value(0).fill('14');
    await value(1).fill('15');
    await launch.click();
    const cancel=gen.getByRole('button',{name:'取消剩余试拍',exact:true});
    await cancel.waitFor();
    const second=mock.groups[1];
    assert.equal(second.payload.image,input);
    const poll=page.waitForRequest(r=>r.url().endsWith('/api/jobs/'+second.jobs[1].id));
    complete(second.jobs[0]);
    await poll;
    const partial=await save();
    assert.deepEqual(partial.pending[id].motion,{axis:'seed',values:[14,15]});
    assert.equal(partial.pending[id].id,second.jobs[1].id);
    assert.deepEqual(partial.versions.map(v=>v.params.seed),[seed,seed,14]);
    await page.reload({waitUntil:'networkidle'});
    await cancel.click();
    await run.waitFor();
    assert.deepEqual(mock.cancelled,[second.jobs[1].id]);
    assert.equal(mock.groups.length,2);
    const final=await save();
    assert.deepEqual(final.pending,{});
    assert.deepEqual(final.versions,partial.versions);
    // The parameter editor accepts more precision than a normal slider step.
    mock.receipt=null;
    mock.loseNext=true;
    await run.click();
    await dialog.locator('[data-count="2"]').click();
    await dialog.locator('[data-axis="noise_aug_strength"]').click();
    await value(0).fill('0.125');
    await value(1).fill('0.25');
    await launch.click();
    await run.waitFor();
    const third=mock.groups[2];
    assert.equal(third.payload.image,input);
    assert.deepEqual(third.payload.values,[.125,.25]);
    await page.click('.result .versions');
    await page.click('.vp-card[data-id="'+third.jobs[0].id+'"] .vp-select');
    await page.click('.vp-motion-apply');
    const noise=field('noise_aug_strength');
    assert.equal(await noise.inputValue(),'0.125');
    assert.equal(await noise.locator('..').locator('output').textContent(),'0.125');
    await save();
    await page.reload({waitUntil:'networkidle'});
    assert.equal(await noise.inputValue(),'0.125');
    assert.equal(mock.groups.length,3);
    assert.deepEqual(errors,[]);
    console.log('Motion takes, partial receipts, apply and undo, reload and cancellation passed.');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
