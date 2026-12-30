/** Reopen the two-group film created by tools/test_browser.py --story --fork. */
const assert=require('node:assert/strict');
const {readFile}=require('node:fs/promises');
const {chromium}=require('playwright');

(async()=>{
  const {YUKII_URL:baseURL,YUKII_REVISION_BUNDLE:bundle}=process.env;
  assert.ok(bundle&&/^http:\/\/127\.0\.0\.1:\d+$/.test(baseURL)&&new URL(baseURL).port!=='7821');
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
    const page=await browser.newPage({baseURL,viewport:{width:1620,height:1000}});
    page.setDefaultTimeout(15000);
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.on('request',r=>{
      if(r.method()==='POST'&&/\/api\/(jobs|runs)(\/|$)/.test(r.url()))errors.push(r.url());
    });
    const reply=await page.request.post('/api/bundles',{
      headers:{'Content-Type':'application/zip'},data:await readFile(bundle)
    });
    assert.equal(reply.status(),201);
    const {id,document:doc}=await reply.json();
    const [a,b]=doc.groups,[revision,original]=doc.exports;
    assert.equal(doc.groups.length,2);
    assert.deepEqual(doc.timeline,revision.sequence);
    const cutA=original.sequence.clips,cutB=revision.sequence.clips;
    assert.deepEqual(cutA[0],cutB[0]);
    assert.equal(cutA[1].originNodeId,a.ids[9]);
    assert.equal(cutB[1].originNodeId,b.ids[9]);
    assert.notEqual(cutA[1].url,cutB[1].url);
    await page.goto('/?project='+id,{waitUntil:'networkidle'});
    const dialog=page.locator('#conform.cf-branch[open]');
    const ui=key=>dialog.locator('.cf-'+key);
    const choice=dialog.locator('.cf-row[data-key="clips:1"] .cf-check');
    async function open(group){
      if(await page.isVisible('#timeline'))await page.click('#cut');
      await page.click('#fit');
      await page.locator('#groups [data-group="'+group.id+'"]').click({button:'right'});
      await page.locator('#menu').getByText('切换镜头组',{exact:true}).click();
      await dialog.waitFor();
      assert.equal(await ui('branch-name').textContent(),group.name);
    }
    async function view(mode,clip){
      await ui(mode).click();
      await dialog.locator('.cf-seek:enabled').waitFor();
      await ui('seek').evaluate(el=>{
        el.value='72';
        el.dispatchEvent(new Event('input',{bubbles:true}));
      });
      await page.waitForFunction(({url,time})=>[...document.querySelectorAll('#conform .cf-mount video')]
        .some(v=>v.getClientRects().length&&v.readyState>=2&&!v.seeking&&v.currentSrc.endsWith(url)&&
          Math.abs(v.currentTime-time)<.04),{url:clip.url,time:clip.start+(3-47/24)*clip.speed});
      assert.equal(await ui('frame').innerText(),'第 73 帧');
      if(process.env.YUKII_CAPTURE)await page.screenshot({path:'.local/story-return-'+mode+'.png'});
    }
    async function apply(expected){
      await ui('apply').click();
      await dialog.waitFor({state:'hidden'});
      await page.click('#saved');
      await page.waitForFunction(()=>document.querySelector('#saved').textContent==='本机已保存');
      const {document:after}=await (await page.request.get('/api/projects/'+id)).json();
      assert.deepEqual(after.timeline,expected);
      for(const key of ['nodes','groups','edges','exports'])assert.deepEqual(after[key],doc[key]);
    }
    await open(a);
    assert.equal(await ui('row').count(),1);
    assert.ok(!await choice.isChecked());
    await choice.check();
    await view('original',cutB[1]);
    await view('new',cutA[1]);
    await apply(original.sequence);
    await page.reload({waitUntil:'networkidle'});
    await open(b);
    assert.ok(await choice.isChecked());
    assert.equal(await dialog.locator('.cf-check:checked').count(),1);
    await view('batch',cutB[1]);
    await apply(revision.sequence);
    // The exported films include the complete composite. Compare them at
    // the same instant as the source check above, then resume that frame.
    await page.click('#timeline [data-action=compareExports]');
    const compare=page.locator('#exportCompare[open]');
    await compare.waitFor();
    await compare.locator('.ec-marker').selectOption('53');
    assert.match(await compare.locator('.ec-frame-a').innerText(),/第 54 帧/);
    await compare.locator('.ec-seek').evaluate(el=>{
      el.value='72';
      el.dispatchEvent(new Event('input',{bubbles:true}));
    });
    await page.waitForFunction(urls=>{
      const players=[...document.querySelectorAll('#exportCompare video')];
      return players.length===2&&players.every((v,i)=>v.currentSrc.endsWith(urls[i])&&
        v.readyState>=2&&!v.seeking&&Math.floor(v.currentTime*24)===72);
    },[original.url,revision.url]);
    for(const mode of ['pair','wipe']){
      await compare.locator('.ec-'+mode).click();
      if(process.env.YUKII_CAPTURE)await compare.screenshot({path:'.local/exports-'+mode+'.png'});
    }
    await compare.locator('.ec-restore-a').click();
    await compare.waitFor({state:'hidden'});
    assert.equal(await page.textContent('.tl-counter'),'73 / 102 帧');
    for(const [i,expected] of [original.sequence,revision.sequence].entries()){
      if(i)await page.click('#undo');
      await page.click('#saved');
      await page.waitForFunction(()=>document.querySelector('#saved').textContent==='本机已保存');
      const {document:saved}=await (await page.request.get('/api/projects/'+id)).json();
      assert.deepEqual(saved.timeline,expected);
      assert.deepEqual(saved.exports,doc.exports);
    }
    assert.deepEqual(errors,[]);
    console.log('PASS portable fork, both sources and exports at frame 73, reverse and forward switch, snapshot restore and undo');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
