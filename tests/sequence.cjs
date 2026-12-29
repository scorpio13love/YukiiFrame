/** Real asset upload and project persistence, simulated SVD queue. Use tools/test_browser.py. */
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {chromium}=require('playwright');
const baseURL=process.env.YUKII_URL;
const seed=2**31-1;
const endpoint='/api/jobs/sequence';
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');

// A small silent VP8 clip exercises playback without a model or fixture files.
async function sample(page){
  const bytes=await page.evaluate(async()=>{
    const canvas=document.createElement('canvas');
    canvas.width=160;canvas.height=90;
    const ctx=canvas.getContext('2d'),stream=canvas.captureStream(12);
    const recorder=new MediaRecorder(stream,{mimeType:'video/webm;codecs=vp8'});
    const result=new Promise((resolve,reject)=>{
      recorder.ondataavailable=e=>resolve(e.data);
      recorder.onerror=e=>reject(e.error);
    });
    recorder.start();
    for(const color of ['#39546e','#868ae5','#7fc3d1']){
      ctx.fillStyle=color;
      ctx.fillRect(0,0,canvas.width,canvas.height);
      await new Promise(resolve=>setTimeout(resolve,120));
    }
    recorder.stop();
    const blob=await result;
    stream.getTracks().forEach(track=>track.stop());
    return Array.from(new Uint8Array(await blob.arrayBuffer()));
  });
  return Buffer.from(bytes);
}

function complete(job){
  Object.assign(job,{status:'done',progress:1,video_url:'/outputs/'+job.id+'.mp4'});
}

async function queue(page,errors){
  const gpu={name:'Simulated device',total_mb:0,free_mb:0};
  const video=await sample(page);
  const state={groups:[],receipts:[],polls:[],cancelled:[],loseNext:false};
  await page.route('**/api/models**',route=>route.fulfill({json:{gpu,models:[
    {id:'still',name:'Test SD',kind:'SD',capability:'image',ready:true},
    {id:'motion',name:'Test SVD',kind:'SVD',capability:'video',ready:true}
  ]}}));
  await page.route('**/api/device**',route=>route.fulfill({json:{gpu,loaded:[]}}));
  await page.route('**/outputs/*.mp4',route=>route.fulfill({contentType:'video/webm',body:video}));
  await page.route('**/api/jobs**',route=>{
    const req=route.request(),method=req.method(),path=new URL(req.url()).pathname;
    if(method==='POST'&&path===endpoint){
      const payload=req.postDataJSON();
      const {submission_id,model_id,seed,steps,fps,image_fit}=payload;
      const jobs=Array.from({length:3},(_,i)=>({
        id:randomUUID().replaceAll('-',''),submission_id,submission_index:i,model_id,model_name:'Test SVD',
        mode:'img2vid',width:1024,height:576,fps,steps,image_fit,seed,segment_seed:(seed+i)%2**31,
        segments:i+1,segment_count:3,frames:14+13*i,status:'queued',progress:0,video_url:null
      }));
      state.groups.push({payload,jobs});
      if(state.loseNext){
        state.loseNext=false;
        jobs.forEach(complete);
        return route.abort('failed');
      }
      return route.fulfill({status:202,json:{jobs}});
    }
    if(method==='GET'&&path==='/api/jobs')return route.fulfill({json:{jobs:[]}});
    for(const {jobs,payload} of state.groups){
      const receipt='/api/jobs/submissions/'+payload.submission_id;
      if(method==='GET'&&path===receipt){
        state.receipts.push(payload.submission_id);
        return route.fulfill({json:{jobs}});
      }
      if(method==='POST'&&path===receipt+'/cancel'){
        for(const job of jobs)if(['queued','running'].includes(job.status)){
          state.cancelled.push(job.id);
          job.status='cancelled';
          job.cancel_requested=true;
        }
        return route.fulfill({json:{jobs}});
      }
      const job=jobs.find(j=>path==='/api/jobs/'+j.id);
      if(method==='GET'&&job){
        state.polls.push(job.id);
        if(job.status==='queued')Object.assign(job,{status:'running',progress:.25});
        return route.fulfill({json:job});
      }
    }
    errors.push(method+' '+path);
    return route.fulfill({status:400,json:{error:'Unexpected request'}});
  });
  return state;
}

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
    const mock=await queue(page,errors);
    await page.goto('/',{waitUntil:'networkidle'});
    await page.fill('#title','三段续拍 · 浏览器回归');
    await page.setInputFiles('#file',{name:'首帧.png',mimeType:'image/png',buffer:png});
    await page.locator('.reference').getByRole('button',{name:'图生视频',exact:true}).click();
    const gen=page.locator('.node.gen').last(),id=await gen.getAttribute('id');
    const field=key=>gen.locator('[data-ui="'+key+'"]');
    const segments=field('segments'),run=field('run');
    const input=await field('sourceImage').getAttribute('src');
    assert.match(input,/^\/api\/assets\/[a-f0-9]{64}$/);
    assert.deepEqual(await segments.evaluate(el=>Array.from(el.options,o=>o.value)),['1','2','3','4']);
    assert.equal(await segments.inputValue(),'1');
    assert.match(await gen.locator('.svd-size').innerText(),/14 帧/);
    await segments.selectOption('3');
    await field('fps').selectOption('5');
    assert.match(await gen.locator('.svd-size').innerText(),/40 帧/);
    assert.match(await field('fps').locator('option:checked').innerText(),/8 秒/);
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
    async function submit(lost=false){
      const index=mock.groups.length;
      mock.loseNext=lost;
      const accepted=lost?page.waitForRequest(r=>r.method()==='GET'&&r.url().includes('/api/jobs/submissions/')):
        page.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname===endpoint);
      await run.click();
      await accepted;
      assert.equal(mock.groups.length,index+1);
      const {jobs,payload}=mock.groups[index];
      assert.match(payload.submission_id,/^[a-f0-9]{32}$/);
      assert.equal(new Set(mock.groups.map(g=>g.payload.submission_id)).size,index+1);
      assert.equal(payload.count,3);
      assert.equal(payload.seed,seed);
      assert.equal(payload.model_id,'motion');
      assert.equal(payload.fps,5);
      assert.equal(payload.image_fit,'contain');
      assert.match(payload.image,/^data:image\/(jpeg|png);base64,.+/);
      assert(!Object.hasOwn(payload,'segments'));
      assert(!Object.hasOwn(payload,'url'));
      return jobs;
    }
    async function preview(job){
      await page.waitForFunction(url=>{
        const video=document.querySelector('.result video');
        return video?.videoWidth===160&&new URL(video.src).pathname===url;
      },job.video_url);
      // The cumulative version and the requested sequence can have different
      // durations. Only a shared boundary frame is omitted for each continuation.
      const result=page.locator('.result:has(video)');
      assert.equal(await result.locator('[data-ui=meta]').textContent(),'5 fps · '+job.frames/5+' 秒');
    }
    async function advance(jobs,index){
      const next=jobs[index+1];
      const poll=next?page.waitForRequest(r=>r.method()==='GET'&&r.url().endsWith('/api/jobs/'+next.id)):null;
      complete(jobs[index]);
      if(poll)await poll;
      await preview(jobs[index]);
    }
    async function finished(expected){
      await gen.locator('[data-ui=run]:enabled').waitFor();
      const {pending,versions,assets}=await save();
      assert.deepEqual(pending,{});
      assert.deepEqual(versions.map(v=>v.id),expected.map(j=>j.id));
      assert.deepEqual(assets.filter(a=>a.kind==='video').map(a=>a.url),expected.map(j=>j.video_url));
      for(const [i,v] of versions.entries()){
        assert.equal(v.kind,'video');
        assert.equal(v.url,expected[i].video_url);
        assert.equal(v.params.url,input);
        assert.equal(v.params.seed,seed);
        assert.equal(v.params.segments??1,expected[i].segments);
        assert.equal(v.params.fps,5);
        assert.equal(v.params.image_fit,'contain');
      }
      assert.deepEqual(errors,[]);
      return versions;
    }

    await save();
    const first=await submit();
    await advance(first,0);
    const partial=await save();
    assert.equal(partial.pending[id].id,first[1].id);
    assert.equal(partial.pending[id].params.segments,3);
    assert.deepEqual(partial.versions.map(v=>v.id),[first[0].id]);
    assert.equal(partial.versions[0].params.segments,undefined);
    assert.match(await gen.locator('.jobnote').textContent(),/已有 1 段版本/);
    await page.reload({waitUntil:'networkidle'});
    await preview(first[0]);
    assert.equal(mock.groups.length,1);
    await advance(first,1);
    await advance(first,2);
    const original=await finished(first);
    assert.equal(await gen.locator('.jobnote').textContent(),'');
    await page.reload({waitUntil:'networkidle'});
    await preview(first[2]);
    assert.deepEqual((await save()).versions,original);

    const second=await submit();
    await advance(second,0);
    await gen.getByRole('button',{name:'取消剩余续拍',exact:true}).click();
    const kept=[...first,second[0]];
    await finished(kept);
    assert.deepEqual(mock.cancelled,second.slice(1).map(j=>j.id));
    assert.match(await gen.locator('.jobnote').textContent(),/再次生成会从原图开始/);
    await preview(second[0]);

    // All outputs exist server-side, but the acknowledgement never reached the browser.
    const third=await submit(true);
    await preview(third[2]);
    const final=await finished([...kept,...third]);
    assert.deepEqual(mock.receipts,[third[0].submission_id]);
    assert.deepEqual([...new Set(mock.polls)],mock.groups.flatMap(g=>g.jobs.map(j=>j.id)));
    await page.reload({waitUntil:'networkidle'});
    await preview(third[2]);
    assert.deepEqual((await save()).versions,final);
    assert.equal(mock.groups.length,3,'Receipt recovery must not resubmit a sequence');
    assert.equal(mock.receipts.length,1);
    assert.deepEqual(errors,[]);
    console.log('Cumulative video versions, reload, partial cancellation and lost receipt recovery passed.');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
