/** Real browser ZIP round trip against a running studio. No models needed. */
const assert=require('node:assert/strict');
const {readFile}=require('node:fs/promises');
const {chromium}=require('playwright');

(async()=>{
  const baseURL=process.env.YUKII_URL||'http://127.0.0.1:7821';
  const browser=await chromium.launch({channel:'chrome',headless:true});
  const page=await browser.newPage({baseURL,viewport:{width:1440,height:900},acceptDownloads:true});
  const failures=[];
  page.setDefaultTimeout(10000);
  page.on('pageerror',e=>failures.push(e.message));
  await page.route('**/api/jobs',route=>{
    if(route.request().method()==='GET')return route.continue();
    failures.push('Unexpected inference request');
    return route.abort();
  });
  await page.addInitScript(()=>{window.showSaveFilePicker=undefined;});
  const title='项目包回归 '+Date.now(),alias='山间小屋';
  const button=name=>page.getByRole('button',{name,exact:true});
  const current=()=>new URL(page.url()).searchParams.get('project');
  async function project(id){
    const response=await page.request.get('/api/projects/'+id);
    assert.equal(response.status(),200);
    return response.json();
  }
  async function save(){
    await page.click('#saved');
    await page.waitForFunction(()=>document.getElementById('saved').textContent==='本机已保存');
    assert.match(current(),/^[a-f0-9]{32}$/);
    return project(current());
  }
  async function projects(){
    if(!await button('导入项目包').isVisible())await page.click('#projects');
  }
  async function upload(name,buffer){
    await projects();
    const [chooser]=await Promise.all([page.waitForEvent('filechooser'),button('导入项目包').click()]);
    const [response]=await Promise.all([
      page.waitForResponse(r=>r.url().endsWith('/api/bundles')&&r.request().method()==='POST'),
      chooser.setFiles({name,mimeType:'application/zip',buffer}),
    ]);
    return response;
  }
  try{
    await page.goto('/',{waitUntil:'networkidle'});
    await page.fill('#title',title);
    const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
    await page.setInputFiles('#file',{name:'森林.png',mimeType:'image/png',buffer:png});
    await page.waitForSelector('.reference img');
    await page.click('#assets');
    await button('收藏').click();
    await button('改名').click();
    await page.getByLabel('项目内别名').fill(alias);
    await button('保存').click();
    await page.click('.lib-tag-edit');
    await page.fill('.lib-tag-input','外景，黄昏, 外景');
    await page.locator('.lib-tag-input').press('Enter');
    await page.locator('.lib-tag-filter').selectOption('外景');
    await page.locator('#panel').getByText('加入时间线',{exact:true}).click();
    await page.waitForSelector('.tl-visual .tl-clip');
    await page.getByLabel('画面适配').selectOption('cover');
    const original=await save();
    console.log('Source',original.id);
    const url=original.document.assets[0].url;
    assert.deepEqual(original.document.assetInfo[url],{favorite:true,name:alias,tags:['外景','黄昏']});
    assert.equal(original.document.timeline.clips[0].url,url);
    assert.equal(original.document.timeline.clips[0].fit,'cover');

    await projects();
    const [file]=await Promise.all([page.waitForEvent('download'),button('导出项目包').click()]);
    assert.match(file.suggestedFilename(),/\.zip$/i);
    // Playwright owns this temporary download and cleans it up on context close.
    const zip=await readFile(await file.path());
    assert.equal(zip.readUInt32LE(),0x04034b50);
    assert.ok(zip.includes(png),'The uploaded media must travel with the project');
    // Simulate only the native file handle. Chrome streams the real server
    // response through the same TransformStream as a desktop save.
    await page.evaluate(()=>{
      window.showSaveFilePicker=async options=>{
        window.savedName=options.suggestedName;
        const chunks=[];
        return {createWritable:async()=>new WritableStream({
          write(chunk){chunks.push(chunk);},
          async close(){window.savedBytes=Array.from(new Uint8Array(await new Blob(chunks).arrayBuffer()));}
        })};
      };
    });
    await button('导出项目包').click();
    await page.waitForFunction(()=>window.savedBytes?.length);
    const stream=Buffer.from(await page.evaluate(()=>window.savedBytes));
    assert.ok(stream.includes(png));
    assert.equal(await page.evaluate(()=>window.savedName),title+'.yukii.zip');
    const created=await upload(file.suggestedFilename(),zip);
    assert.equal(created.status(),201,await created.text());
    const copyTitle=title+' · 导入副本';
    await page.waitForFunction(s=>document.querySelector('#title').value===s,copyTitle);
    const copy=await save();
    console.log('Imported',copy.id,zip.length,'bytes');
    assert.notEqual(copy.id,original.id);
    assert.equal(copy.title,copyTitle);
    assert.deepEqual(copy.document.assetInfo,original.document.assetInfo);
    assert.deepEqual(copy.document.timeline,original.document.timeline);
    assert.deepEqual(copy.document.assets,original.document.assets);
    assert.deepEqual(copy.document.nodes,original.document.nodes);
    await page.reload({waitUntil:'networkidle'});
    assert.equal(current(),copy.id);
    await page.waitForFunction(()=>document.querySelector('.reference img')?.naturalWidth===1);
    assert.equal(await page.locator('.reference img').getAttribute('src'),url);
    await page.click('#assets');
    await page.locator('.lib-tag-filter').selectOption('黄昏');
    assert.equal(await page.locator('.lib-card:visible').count(),1);
    await page.keyboard.press('Escape');
    assert.deepEqual(await (await page.request.get(url)).body(),png);
    if(!await page.locator('#timeline').isVisible())await page.click('#cut');
    await page.waitForSelector('.tl-visual .tl-clip');
    assert.equal(await page.locator('.tl-visual .tl-clip').count(),1);
    await page.click('#assets');
    await button('只看收藏').click();
    assert.equal(await page.locator('.lib-title').textContent(),alias);
    await button('取消收藏').click();
    await page.locator('#panel [title="关闭"]').click();
    const changed=await save();
    assert.equal(changed.id,copy.id);
    assert.deepEqual(changed.document.assetInfo[url],{name:alias,tags:['外景','黄昏']});
    assert.deepEqual(await project(original.id),original);

    const bad=await upload('损坏的项目.zip',zip.subarray(0,40));
    assert.equal(bad.status(),400);
    const error=(await bad.json()).error;
    assert.ok(error);
    await page.waitForFunction(s=>document.querySelector('#notice').textContent.includes(s),error);
    assert.equal(current(),copy.id);
    assert.equal(await page.inputValue('#title'),copyTitle);
    assert.deepEqual(await project(copy.id),changed);
    assert.deepEqual(await project(original.id),original);
    assert.deepEqual(failures,[]);
    console.log('Project ZIP download, import, favorites, media, timeline and invalid ZIP recovery OK');
  }catch(error){
    console.error('Page',page.url(),'Notice',await page.locator('#notice').textContent(),failures);
    throw error;
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
