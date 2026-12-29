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
    assert.deepEqual(errors,[]);
    console.log('PASS portable fork, both video sources at frame 73, reverse and forward switch, unchanged exports');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
