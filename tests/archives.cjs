/** Chrome integration against a running studio + FFmpeg. No inference requests. */
const {chromium} = require('playwright');
const assert = require('node:assert/strict');
const baseURL = process.env.YUKII_URL || 'http://127.0.0.1:7821';

(async () => {
  const browser = await chromium.launch({channel:'chrome', headless:true});
  const context = await browser.newContext({baseURL, viewport:{width:1440,height:900}});
  context.setDefaultTimeout(8000);
  const failures = [];
  context.on('page', p => p.on('pageerror', err => failures.push(err.message)));
  await context.route('**/api/jobs', route => {
    if (route.request().method() === 'GET') return route.continue();
    failures.push('Unexpected generation request');
    return route.abort();
  });
  const page = await context.newPage();
  const stamp = Date.now();
  const title = '剪辑回归 ' + stamp, archive = '定稿 ' + stamp;
  const urlFor = id => '/?project=' + id + '&timeline=1';
  const current = p => new URL(p.url()).searchParams.get('project');
  const project = async id => {
    const r = await context.request.get('/api/projects/' + id);
    assert.ok(r.ok(), 'Project was not persisted');
    return r.json();
  };
  async function save(p) {
    await p.click('#saved');
    await p.waitForFunction(() => document.querySelector('#saved').textContent === '本机已保存');
    const id = current(p);
    assert.match(id, /^[a-f0-9]{32}$/);
    return project(id);
  }
  async function linked(p,id,name) {
    await p.goto(urlFor(id), {waitUntil:'networkidle'});
    await p.waitForSelector('#timeline:visible');
    assert.equal(await p.inputValue('#title'),name);
    assert.equal(current(p),id);
    assert.equal(await p.locator('.tl-clip').count(),1);
  }
  async function duration(p, value) {
    await p.locator('.tl-visual .tl-clip').click();
    const field = p.getByLabel('时长 (秒)');
    await field.fill(String(value));
    await field.press('Tab');
  }
  async function archives() {
    await page.click('#projects');
    await page.getByRole('button',{name:'项目存档',exact:true}).click();
  }
  try {
    await page.goto('/',{waitUntil:'networkidle'});
    await page.fill('#title',title);
    const original = (await save(page)).id;
    console.log('Original project',original);
    const png = await page.evaluate(() => {
      const c=document.createElement('canvas');
      c.width=64; c.height=36;
      const ctx=c.getContext('2d');
      ctx.fillStyle='#21506a'; ctx.fillRect(0,0,64,36);
      ctx.fillStyle='#f4db94'; ctx.fillRect(15,6,34,24);
      ctx.fillStyle='#112b45'; ctx.fillRect(31,6,2,24); ctx.fillRect(15,17,34,2);
      return c.toDataURL().split(',')[1];
    });
    await page.setInputFiles('#file',{name:'窗景.png',mimeType:'image/png',buffer:Buffer.from(png,'base64')});
    await page.click('.reference .toCut');
    await duration(page,0.5);
    const submitted = page.waitForRequest(r => r.url().endsWith('/api/exports') && r.method()==='POST');
    await page.click('.tl-export');
    const sequence = (await submitted).postDataJSON();
    assert.equal(sequence.clips[0].duration,0.5);
    await page.waitForSelector('.tl-download:visible',{timeout:30000});
    const url = await page.locator('.tl-download').getAttribute('href');
    assert.match(url,/^\/exports\/[a-f0-9]{32}\.mp4$/);
    const mp4 = await context.request.get(url);
    assert.equal(mp4.status(),200);
    assert.equal((await mp4.body()).toString('ascii',4,8),'ftyp');
    const exported = await save(page);
    assert.deepEqual(exported.document.exports[0].sequence,sequence);
    assert.equal(exported.document.exports[0].url,url);
    await duration(page,0.9);
    assert.equal((await save(page)).document.timeline.clips[0].duration,0.9);
    await linked(page,original,title);
    await page.click('#history');
    await page.getByRole('button',{name:/本项目成片记录 · 1/}).click();
    assert.equal(await page.locator('#panel a[download]').getAttribute('href'),url);
    await page.getByRole('button',{name:'恢复剪辑快照'}).click();
    assert.deepEqual((await save(page)).document.timeline,sequence);
    await archives();
    await page.getByLabel('存档名称').fill(archive);
    await page.getByRole('button',{name:'保存存档'}).click();
    await page.getByText(archive,{exact:true}).waitFor();
    await page.click('#panel [title="关闭"]');
    await duration(page,1.2);
    const modified = await save(page);
    assert.equal(modified.document.timeline.clips[0].duration,1.2);
    await archives();
    await page.locator('#panel .item').filter({hasText:archive}).getByRole('button',{name:'打开为副本'}).click();
    await page.waitForFunction(s => document.querySelector('#title').value === s,archive + ' · 存档副本');
    const copy = await save(page);
    console.log('Restored project',copy.id,'Export',url);
    assert.notEqual(copy.id,original);
    assert.deepEqual(copy.document.timeline,sequence);
    assert.deepEqual(copy.document.exports,exported.document.exports);
    assert.deepEqual(copy.document.nodes,exported.document.nodes);
    const other = await context.newPage();
    await linked(other,original,title);
    await linked(page,copy.id,copy.title);
    await duration(page,0.75);
    const editedCopy = await save(page);
    assert.equal(editedCopy.id,copy.id);
    assert.equal(editedCopy.document.timeline.clips[0].duration,0.75);
    assert.deepEqual((await project(original)).document.timeline,modified.document.timeline);
    await other.reload({waitUntil:'networkidle'});
    assert.equal(current(other),original);
    await duration(other,1.5);
    assert.equal((await save(other)).id,original);
    await page.reload({waitUntil:'networkidle'});
    assert.equal(current(page),copy.id);
    assert.deepEqual((await project(copy.id)).document.timeline,editedCopy.document.timeline);
    assert.equal((await project(original)).document.timeline.clips[0].duration,1.5);
    assert.deepEqual(failures,[]);
    console.log('MP4 history, timeline restore, archive copy, deep links and tab isolation passed.');
  } catch (error) {
    console.error('Page:', page.url(), 'Notice:', await page.locator('#notice').textContent(), failures);
    throw error;
  } finally {
    await browser.close();
  }
})().catch(e => {console.error(e);process.exitCode=1;});
