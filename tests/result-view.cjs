/** Version navigation on live result nodes, including a decodable H.264 take. */
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {chromium}=require('playwright');

(async()=>{
  const baseURL=process.env.YUKII_URL;
  assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(baseURL)&&new URL(baseURL).port!=='7821');
  const browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-gpu']});
  try{
    const page=await browser.newPage({baseURL,viewport:{width:1440,height:900}});
    page.setDefaultTimeout(8000);
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    const G=await import('../web/graph.js');
    const doc=G.createFilmDocument();
    const [,gen,image,motion,film]=doc.nodes;
    doc.view={x:188,y:100,k:1};
    motion.x=gen.x=-800;
    image.x=0;film.x=420;
    doc.nodes[0].x=-1200;
    motion.y=650;
    const movie=execFileSync(process.env.YUKII_FFMPEG||'ffmpeg',[
      '-v','error','-f','lavfi','-i','testsrc2=size=320x180:rate=7:duration=2',
      '-c:v','libx264','-threads','1','-movflags','empty_moov+frag_keyframe','-f','mp4','pipe:1'
    ],{windowsHide:true});
    await page.route('**/outputs/*.mp4',r=>r.fulfill({contentType:'video/mp4',body:movie}));
    const still=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
    await page.route('**/outputs/*.png',r=>r.fulfill({contentType:'image/png',body:still}));
    for(const n of [gen,motion])for(let i=0;i<(n.video?3:9);i++){
      const id=G.uid().replaceAll('-','');
      G.record(doc,n,{id,seed:i,[n.video?'video_url':'image_url']:'/outputs/'+id+(n.video?'.mp4':'.png')},G.settings(doc,n));
    }
    const response=await page.request.post('/api/projects',{data:{title:'Version navigation',document:doc}});
    assert.ok(response.ok(),await response.text());
    const {id}=await response.json();
    await page.goto('/?project='+id,{waitUntil:'networkidle'});
    const card=page.locator('#imageNode'),video=page.locator('[id="'+film.id+'"]');
    const current=card.locator('.result-take[aria-current]');
    const check=async number=>{
      assert.equal(await current.innerText(),String(number).padStart(2,'0'));
      assert.equal(await card.locator('[data-ui=result]').getAttribute('src'),gen.versions[number-1].url);
    };
    assert.equal(await card.locator('.result-take').count(),6);
    await check(9);
    await card.locator('h2').click();
    const location=await card.boundingBox();
    await card.locator('.result-take').first().click();
    await check(4);
    for(const [key,num] of [['ArrowLeft',3],['Home',1],['ArrowRight',2],['End',9]]){
      assert.ok(await current.evaluate(b=>b===document.activeElement));
      await page.keyboard.press(key);
      await check(num);
      assert.deepEqual(await card.boundingBox(),location);
    }
    await card.locator('.version').click();
    assert.equal(await card.locator('.version').getAttribute('aria-pressed'),'false');
    await video.locator('.result-take').first().click();
    await page.waitForFunction(()=>document.querySelector('.node.result video')?.readyState>=2);
    assert.equal(await video.locator('video').getAttribute('src'),motion.versions[0].url);
    for(const selector of ['.versions','.compare','.pick-ranges','.capture','.continue','.toCut']){
      assert.ok(await video.locator(selector).isVisible(),selector);
    }
    for(const node of [card,video]){
      assert.ok(await node.evaluate(root=>[...root.querySelectorAll('button,.variants,.media-tools,.result-rail')]
        .every(el=>el.scrollWidth<=el.clientWidth+1)));
    }
    await page.click('#undo');
    assert.equal(await video.locator('video').getAttribute('src'),motion.versions[2].url);
    await page.click('#scanShots');
    const movieItem=page.locator('#shotShelf button').filter({hasText:'视频'});
    await movieItem.click();
    await movieItem.locator('canvas').waitFor();
    assert.match(await movieItem.innerText(),/版本 3 \/ 3/);
    await video.locator('.result-take').first().click();
    assert.match(await movieItem.innerText(),/版本 1 \/ 3/);
    assert.equal(await page.locator('#shotShelf video').count(),0);
    await page.click('#shotBack');
    assert.deepEqual(errors,[]);
    console.log('PASS image and video result navigation, keyboard focus, layout, pinning and undo');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
