/** Job recovery against a running studio. All model and generation endpoints are mocked. */
const assert = require('node:assert/strict');
const {chromium} = require('playwright');
const {randomUUID} = require('node:crypto');
const baseURL = process.env.YUKII_URL || 'http://127.0.0.1:7821';
const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

(async () => {
  const browser = await chromium.launch({channel:'chrome',headless:true});
  const page = await browser.newPage({baseURL,viewport:{width:1440,height:900},serviceWorkers:'block'});
  page.setDefaultTimeout(10000);
  const errors = [], jobs = [], polls = [];
  const title = '任务恢复回归 ' + Date.now();
  let release, firstDone = false, reconnect = false;
  const gate = new Promise(resolve => { release = resolve; });
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/api/models**', route => route.fulfill({json:{
    models:[{id:'offline',name:'Offline SD',kind:'SD',ready:true,capability:'image'}],
    gpu:{name:'Offline test',total_mb:0,free_mb:0}
  }}));
  await page.route('**/api/jobs**', async route => {
    const req = route.request(), path = new URL(req.url()).pathname;
    if (req.method()==='POST' && path==='/api/jobs') {
      const job = {...req.postDataJSON(),id:randomUUID().replaceAll('-',''),mode:'txt2img',status:'queued',progress:0};
      jobs.push(job);
      if (jobs.length === 1) await gate;
      return route.fulfill({status:202,json:job});
    }
    if (req.method()==='GET' && path==='/api/jobs') return route.fulfill({json:{jobs}});
    const job = jobs.find(item => path==='/api/jobs/'+item.id);
    if (!job || req.method()!=='GET') {
      errors.push(req.method()+' '+path);
      return route.fulfill({status:404,json:{error:'Unexpected request'}});
    }
    polls.push(job.id);
    if (job===jobs[1] && !reconnect) {
      return route.fulfill({status:503,json:{error:'模拟网络中断'}});
    }
    const done = job===jobs[0] ? firstDone : reconnect;
    return route.fulfill({json:done
      ? {...job,status:'done',progress:1,image_url:png}
      : {...job,status:'running',progress:0.4}});
  });

  async function project(id) {
    const response = await page.request.get('/api/projects/'+id);
    assert.ok(response.ok());
    return (await response.json()).document;
  }
  async function save() {
    await page.click('#saved');
    await page.waitForFunction(() => document.querySelector('#saved').textContent==='本机已保存');
    const id = new URL(page.url()).searchParams.get('project');
    assert.match(id,/^[a-f0-9]{32}$/);
    return id;
  }
  async function verifyResult(id, count) {
    await page.waitForFunction(() => {
      const img=document.querySelector('#result');
      return img?.naturalWidth===1 && !document.querySelector('#run').disabled;
    });
    assert.equal(await save(),id);
    const doc = await project(id);
    assert.deepEqual(doc.pending,{});
    const versions = doc.nodes.find(n=>n.id==='genNode').versions;
    assert.deepEqual(versions.map(v=>v.id),jobs.slice(0,count).map(j=>j.id));
    assert.equal(versions.at(-1).params.prompt,jobs[count-1].prompt);
    assert.equal(jobs.length,count,'Unexpected duplicate POST');
  }
  try {
    await page.goto('/',{waitUntil:'networkidle'});
    await page.fill('#title',title);
    const original = await save();
    console.log('Owner',title,original);

    // A deliberately slow POST overlaps a user-initiated project switch.
    const request = page.waitForRequest(r=>r.method()==='POST' && r.url().endsWith('/api/jobs'));
    await page.click('#run');
    await request;
    await page.click('#projects');
    await page.getByRole('button',{name:'空白项目',exact:true}).click();
    release();
    await page.waitForSelector('#empty:visible');
    await page.fill('#title',title+' · 对照');
    const other = await save();
    console.log('Other project',other);
    assert.notEqual(original,other);
    await page.waitForFunction(async id => {
      const doc = (await (await fetch('/api/projects/'+id)).json()).document;
      return Boolean(doc.pending?.genNode?.id);
    },original,{polling:150,timeout:5000});
    const task = (await project(original)).pending.genNode;
    assert.equal(task.id,jobs[0].id);
    assert.equal(task.params.prompt,jobs[0].prompt);
    assert.deepEqual((await project(other)).pending,{});
    const previousPolls = polls.length;
    await page.click('#projects');
    await page.locator('#panel .item').filter({has:page.getByText(title,{exact:true})})
      .getByRole('button',{name:'打开项目'}).click();
    await page.locator('#run').filter({hasText:'40%'}).waitFor();
    assert.ok(polls.length>previousPolls && polls.at(-1)===task.id);
    firstDone=true;
    await verifyResult(original,1);

    // A transient outage must allow resuming the same job without resubmission.
    await page.locator('#textNode textarea').fill('second prompt '+title);
    await page.click('#run');
    const resume = page.locator('#genNode').getByRole('button',{name:'恢复进度'});
    await resume.waitFor({timeout:15000});
    assert.equal(jobs.length,2);
    assert.ok(polls.filter(id=>id===jobs[1].id).length>=2);
    assert.equal(await save(),original);
    assert.equal((await project(original)).pending.genNode.id,jobs[1].id);
    const before = polls.length;
    reconnect=true;
    await resume.click();
    await page.locator('#run').filter({hasText:'生成图片'}).waitFor();
    await verifyResult(original,2);
    assert.ok(polls.length>before && polls.at(-1)===jobs[1].id);
    const blank=await project(other);
    assert.deepEqual(blank.pending,{});
    assert.deepEqual(blank.nodes,[]);
    assert.deepEqual(errors,[]);
    console.log('Pending ownership, reload monitor and reconnect passed, with exactly two mocked submissions.');
  } catch (error) {
    console.error('Page:',page.url(),'Notice:',await page.locator('#notice').textContent(),errors);
    throw error;
  } finally {
    release();
    await browser.close();
  }
})().catch(e=>{console.error(e);process.exitCode=1;});
