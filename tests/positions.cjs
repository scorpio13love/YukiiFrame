/** Browser-only playhead state over a real, disposable project and PNG assets. */
const assert=require('node:assert/strict');
const {chromium}=require('playwright');

async function fixture(page){
  const {createDocument}=await import('../web/graph.js');
  const doc=createDocument(true);
  doc.view=null; // Desktop imports can have no saved viewport.
  // An older document without optional metadata must remain untouched.
  delete doc.pending;
  delete doc.exports;
  delete doc.assetInfo;
  for(const color of ['red','blue']){
    const bytes=await page.evaluate(fill=>{
      const canvas=document.createElement('canvas');
      canvas.width=160;canvas.height=90;
      const ctx=canvas.getContext('2d');
      ctx.fillStyle=fill;ctx.fillRect(0,0,160,90);
      return canvas.toDataURL().split(',')[1];
    },color);
    const response=await page.request.post('/api/assets',{data:Buffer.from(bytes,'base64'),
      headers:{'Content-Type':'image/png','X-File-Name':color+'.png'}});
    assert.ok(response.ok(),await response.text());
    doc.assets.push(await response.json());
  }
  doc.timeline={width:1280,height:720,fps:24,audio:[],clips:doc.assets.map((asset,i)=>({
    id:'shot'+i,kind:'image',name:asset.name,url:asset.url,assetId:asset.id,start:0,duration:1,
  }))};
  const response=await page.request.post('/api/projects',{data:{title:'Position test',document:doc}});
  assert.ok(response.ok(),await response.text());
  return response.json();
}

(async()=>{
  const baseURL=process.env.YUKII_URL;
  assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(baseURL)&&new URL(baseURL).port!=='7821',
    'Use the isolated YUKII_URL from tools/test_browser.py');
  const browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-gpu']});
  try{
    const page=await browser.newPage({baseURL,viewport:{width:1480,height:970},serviceWorkers:'block'});
    page.setDefaultTimeout(10000);
    await page.addInitScript(()=>{
      window.copiedLinks=[];
      Object.defineProperty(navigator,'clipboard',{value:{
        async writeText(text){window.copiedLinks.push(text);},
      }});
    });
    const errors=[],writes=[];
    page.on('pageerror',error=>errors.push(error.message));
    page.on('request',r=>{
      if(r.method()==='PUT'&&r.url().includes('/api/projects/'))writes.push(r.url());
    });
    const {id}=await fixture(page);
    const project=async()=>await (await page.request.get('/api/projects/'+id)).json();
    await page.goto('/?project='+id+'&timeline=1',{waitUntil:'networkidle'});
    const dialog=page.locator('#positions');
    const field=name=>dialog.locator('.ps-'+name);
    const open=async()=>{
      await page.click('.tl-timecode');
      await dialog.waitFor();
    };
    const hidden=()=>dialog.waitFor({state:'hidden'});
    const jump=async ordinal=>{
      await field('frame').fill(String(ordinal));
      await field('go').click();
      await hidden();
      await at(ordinal);
    };
    // Verify both the displayed 1-based frame and the visible decoded image.
    async function at(ordinal){
      await page.waitForFunction(n=>{
        if(document.querySelector('.tl-counter')?.textContent.trim()!==n+' / 48 帧')return false;
        const image=[...document.querySelectorAll('.tl-screen .tl-picture img')].find(i=>i.getClientRects().length);
        if(!image?.naturalWidth||!image.complete)return false;
        const ctx=document.createElement('canvas').getContext('2d');
        ctx.drawImage(image,0,0,1,1);
        const [r,g,b]=ctx.getImageData(0,0,1,1).data;
        return !g&&(n<=24?r===255&&!b:b===255&&!r);
      },ordinal);
    }
    await at(1);
    const before=await project();
    const copied=()=>page.evaluate(()=>window.copiedLinks);
    const link=baseURL+'/?project='+id+'&timeline=1&frame=31';
    await open();
    assert.ok(await field('auto').isChecked());
    assert.equal(await field('frame').inputValue(),'1');
    for(const [input,value] of [['frame','0'],['frame','49'],['frame','3.5'],['time','00:60'],['time','2']]){
      await field(input).fill(value);
      assert.ok(await field('go').isDisabled());
      assert.ok(await field('copy').isDisabled());
      assert.ok(await field('add').isDisabled());
      assert.ok((await field('error').textContent()).length);
    }
    await field('time').fill('00:01.250');
    assert.equal(await field('frame').inputValue(),'31');
    const preview=dialog.locator('.ps-preview .tl-picture:not([hidden]) img:not([hidden])');
    await preview.evaluate(img=>img.decode());
    assert.equal(new URL(await preview.evaluate(img=>img.src)).pathname,before.document.timeline.clips[1].url);
    assert.equal(await page.textContent('.tl-counter'),'1 / 48 帧');
    await field('copy').click();
    assert.deepEqual(await copied(),[link]);
    await field('name').fill('灯塔入画');
    await field('add').click();
    const row=dialog.locator('.ps-row[data-id]');
    const key=await row.getAttribute('data-id');
    assert.equal(await row.getAttribute('data-frame'),'30');
    assert.equal(await row.locator('.ps-label').innerText(),'灯塔入画');
    await row.locator('.ps-rename').click();
    await row.locator('input.ps-edit').fill('蓝色片段');
    await row.locator('.ps-save').click();
    assert.equal(await row.getAttribute('data-id'),key);
    assert.equal(await row.locator('.ps-label').innerText(),'蓝色片段');
    await field('time').fill('0.5');
    assert.equal(await field('frame').inputValue(),'13');
    await row.locator('.ps-link').click();
    assert.deepEqual(await copied(),[link,link]);
    await field('go').click();
    await hidden();await at(13);
    await page.locator('.tl-scroll').focus();
    await page.keyboard.press('g');
    await dialog.waitFor();
    assert.equal(await field('time').inputValue(),'00:00.500');
    await row.locator('.ps-jump').click();
    await hidden();await at(31);
    await open();await jump(24);
    const marker=page.locator('.tl-bookmark[data-frame="30"]');
    assert.match(await marker.getAttribute('title'),/蓝色片段/);
    await marker.click();await at(31);
    await open();await jump(25);
    await open();await jump(1);
    assert.ok(await page.isDisabled('#undo'));
    assert.deepEqual(await project(),before);

    // An explicit frame wins over remembered frame 1 exactly once.
    await page.goto(link,{waitUntil:'networkidle'});
    await at(31);
    assert.ok(!new URL(page.url()).searchParams.has('frame'));
    await page.click('#timeline [data-action=nextFrame]');
    await at(32);
    await page.reload({waitUntil:'networkidle'});
    await at(32);
    await open();
    assert.equal(await row.getAttribute('data-id'),key);
    assert.equal(await row.locator('.ps-label').innerText(),'蓝色片段');
    await field('auto').uncheck();
    await jump(48);
    await page.reload({waitUntil:'networkidle'});
    await at(1);
    await open();
    assert.ok(!await field('auto').isChecked());
    await row.locator('.ps-remove').click();
    assert.equal(await row.count(),0);
    await field('close').click();
    await hidden();
    assert.equal(await marker.count(),0);
    await page.reload({waitUntil:'networkidle'});
    await open();
    assert.equal(await row.count(),0);
    await field('close').click();
    await hidden();
    assert.ok(await page.isDisabled('#undo'));
    assert.deepEqual(await project(),before);
    assert.deepEqual(writes,[]);
    assert.deepEqual(errors,[]);
    console.log('Frame navigation, one-shot links, local bookmarks and automatic resume passed.');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
