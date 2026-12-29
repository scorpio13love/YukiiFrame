/** Hold an accepted export response across a project switch. Real local FFmpeg, no model jobs. */
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const {setTimeout:delay}=require('node:timers/promises');

(async()=>{
  const baseURL=process.env.YUKII_URL||'http://127.0.0.1:7821';
  const browser=await chromium.launch({channel:'chrome',headless:true});
  const page=await browser.newPage({baseURL,viewport:{width:1440,height:900},serviceWorkers:'block'});
  page.setDefaultTimeout(10000);
  const title='导出归属回归 '+Date.now();
  const errors=[];
  const requests=[];
  let release,accepted;
  const gate=new Promise(resolve=>{release=resolve;});
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/api/jobs',route=>{
    if(route.request().method()==='GET')return route.continue();
    errors.push('Unexpected inference request');
    return route.abort();
  });
  await page.route('**/api/exports',async route=>{
    const request=route.request();
    if(request.method()!=='POST')return route.continue();
    requests.push(request);
    if(requests.length>1)return route.abort();
    // Let the actual server process the submission. Only the browser's receipt
    // is delayed, so it cannot learn the job ID until it leaves the owner.
    const response=await route.fetch();
    accepted=response;
    await gate;
    await route.fulfill({response});
  });
  const button=name=>page.getByRole('button',{name,exact:true});
  const current=()=>new URL(page.url()).searchParams.get('project');
  async function save(){
    await page.click('#saved');
    await page.waitForFunction(()=>document.getElementById('saved').textContent==='本机已保存');
    assert.match(current(),/^[a-f0-9]{32}$/);
    return current();
  }
  async function get(path){
    const response=await page.request.get(path);
    assert.equal(response.status(),200,path);
    return response.json();
  }
  const history=id=>get('/api/projects/'+id+'/exports');
  async function until(read,reason,timeout=10000){
    const deadline=Date.now()+timeout;
    while(Date.now()<deadline){
      const result=await read();
      if(result)return result;
      await delay(100);
    }
    assert.fail(reason);
  }
  async function checkPanel(url){
    await page.click('#history');
    await button('本项目成片记录 · '+(url?1:0)).click();
    const links=page.locator('#panel a[download]');
    if(url){
      await links.first().waitFor();
      assert.equal(await links.first().getAttribute('href'),url);
    }else{
      await page.getByText('暂无成片',{exact:true}).waitFor();
    }
    assert.equal(await links.count(),url?1:0);
    await page.click('#panel [title="关闭"]');
  }

  try{
    await page.goto('/',{waitUntil:'networkidle'});
    await page.fill('#title',title);
    const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
    await page.setInputFiles('#file',{name:'静帧.png',mimeType:'image/png',buffer:png});
    await page.click('.reference .toCut');
    await page.click('.tl-visual .tl-clip');
    const duration=page.getByLabel('时长 (秒)');
    await duration.fill('0.5');
    await duration.press('Tab');
    const owner=await save();
    console.log('Export owner',owner);
    await page.click('.tl-export');
    await until(()=>accepted,'Export POST was never accepted');
    assert.equal(accepted.status(),202,await accepted.text());
    assert.equal(await requests[0].headerValue('X-Yukii-Project'),owner);
    const sequence=requests[0].postDataJSON();
    assert.equal(sequence.clips[0].duration,.5);
    const {id}=await accepted.json();
    assert.match(id,/^[0-9a-f]{32}$/);
    const url='/exports/'+id+'.mp4';

    await page.click('#projects');
    await button('空白项目').click();
    await page.waitForSelector('#empty:visible');
    await page.fill('#title',title+' · 对照');
    const other=await save();
    console.log('Unrelated project',other);
    assert.notEqual(other,owner);
    const received=page.waitForResponse(r=>r.url()===requests[0].url()&&r.request().method()==='POST');
    release();
    await received;

    const record=await until(async()=>{
      const data=await history(owner);
      if(data.exports.length)return data.exports[0];
      const job=await get('/api/exports/'+id);
      assert.notEqual(job.status,'error',job.error);
    },'Owner did not receive its completed export',30000);
    assert.equal(record.url,url);
    assert.deepEqual(record.sequence,sequence);
    const file=await page.request.get(url);
    assert.ok(file.ok());
    assert.equal((await file.body()).toString('ascii',4,8),'ftyp');
    assert.equal(current(),other);
    assert.deepEqual((await history(other)).exports,[]);
    assert.deepEqual((await get('/api/projects/'+other)).document.exports||[],[]);
    await checkPanel(null);

    await page.click('#projects');
    await page.locator('#panel .item').filter({has:page.getByText(title,{exact:true})})
      .getByRole('button',{name:'打开项目'}).click();
    await page.waitForFunction(name=>document.querySelector('#title').value===name,title);
    assert.equal(current(),owner);
    await checkPanel(url);
    await page.reload({waitUntil:'networkidle'});
    assert.equal(current(),owner);
    await checkPanel(url);
    assert.equal((await history(owner)).exports.length,1);
    assert.deepEqual((await history(other)).exports,[]);
    assert.equal(requests.length,1);
    assert.deepEqual(errors,[]);
    console.log('Delayed export receipt, owner history, reload and project isolation OK',url);
  }catch(error){
    console.error('Page',page.url(),'Notice',await page.locator('#notice').textContent(),errors);
    throw error;
  }finally{
    release();
    await browser.close();
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
