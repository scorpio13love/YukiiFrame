/** Real H.264 clocks, one comparison surface, and independent clip replacement. */
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {chromium}=require('playwright');

(async()=>{
  const baseURL=process.env.YUKII_URL;
  assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(baseURL)&&new URL(baseURL).port!=='7821');
  const browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-gpu']});
  const page=await browser.newPage({baseURL,viewport:{width:1440,height:900}});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(8000);
  const l=s=>page.locator(s);
  const shot=async name=>{
    if(process.env.YUKII_WIPE_SHOTS)await page.screenshot({path:'.local/wipe-'+name+'.png'});
  };
  const videoState=()=>l('.rb-frame video').evaluateAll(nodes=>nodes.map(v=>[v.currentTime,v.paused]));
  const at=async time=>{
    await page.waitForFunction(time=>[...document.querySelectorAll('.rb-frame video')]
      .every(v=>v.paused&&!v.seeking&&Math.abs(v.currentTime-time)<.002),time);
  };
  try{
    const film=execFileSync(process.env.YUKII_FFMPEG,[
      '-v','error','-i','web/lighthouse.mp4','-vf','fps=12,eq=saturation=0.2',
      '-frames:v','24','-c:v','libx264','-bf','0','-threads','1','-movflags','empty_moov+frag_keyframe',
      '-f','mp4','pipe:1'
    ],{windowsHide:true});
    const upload=await page.request.post('/api/assets',{data:film,headers:{'Content-Type':'video/mp4','X-File-Name':'shorter.mp4'}});
    assert.ok(upload.ok(),await upload.text());
    const shorter=(await upload.json()).url;
    await page.route('**/missing-test.mp4',r=>r.fulfill({status:404}));
    await page.goto('/',{waitUntil:'networkidle'});
    const show=async (kinds,replace=false,cue={})=>{
      await page.evaluate(async ({kinds,replace,shorter,cue})=>{
        const {openBoard}=await import('/result-board.js');
        const takes=kinds.map((kind,i)=>{
          const video=kind!=='still',fps=kind==='fast'?24:12;
          const url=video?kind==='fast'?'/lighthouse.mp4':kind==='missing'?'/missing-test.mp4':shorter:
            'data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="480" height="480"><rect width="100%" height="100%" fill="'+(i?'#276b88':'#925044')+'"/></svg>');
          return {label:'节点 0'+(i+1)+' · V'+(i+3),video,v:{url},model:'模型 '+(i+1),p:{fps:video?fps:null,
            prompt:'海岸灯塔，傍晚的光线逐渐变冷，浪花在礁石边缘向上飞溅。',seed:i+10,steps:i+4},
            w:640,h:video?384:640,size:video?'640 × 384':'640 × 640',seconds:kind==='fast'?4.625:2,result:'r'+i};
        });
        window.chosen=null;
        openBoard({takes,initial:takes,onRate:()=>true,
          replacement:replace?{...cue,label:'主画面 02 · 灯塔',accepts:t=>t===takes[1],apply:t=>window.chosen=t.label}:null});
      },{kinds,replace,shorter,cue});
      await page.waitForSelector('.rb-col .rb-frame');
    };
    const close=async()=>{
      await page.click('.rb-close');
      await l('#resultBoard').waitFor({state:'detached'});
    };

    await show(['slow','fast'],true);
    await page.waitForFunction(()=>document.querySelector('.rb-scrub')?.max==='48');
    await l('.rb-wipe-switch').click();
    const divider=l('.rb-divider');
    assert.equal(await divider.getAttribute('aria-valuenow'),'50');
    const box=await divider.boundingBox();
    const move=frac=>page.mouse.move(box.x+box.width*frac,box.y+box.height/2,{steps:4});
    await move(.5);await page.mouse.down();await move(.31);await page.mouse.up();
    assert.equal(await divider.getAttribute('aria-valuenow'),'31');
    await divider.focus();
    await page.keyboard.press('Shift+ArrowRight');
    assert.equal(await divider.getAttribute('aria-valuenow'),'41');
    await page.keyboard.press('Enter');
    assert.equal(await divider.getAttribute('aria-valuenow'),'50');
    const frames=await l('.rb-frame').evaluateAll(nodes=>nodes.map(n=>{
      const r=n.getBoundingClientRect();return [r.x,r.y,r.width,r.height];
    }));
    assert.deepEqual(frames[0],frames[1]);
    assert.ok(frames[0][2]>0&&frames[0][3]>0);
    assert.match(await l('.rb-frame').first().evaluate(el=>getComputedStyle(el).clipPath),/50%/);
    await l('.rb-next').click();
    await at(1/24);
    assert.deepEqual(await l('.rb-indicator').allTextContents(),['第 1 帧','第 2 帧']);
    await l('.rb-position').click();
    await l('.rb-jump').fill('17');
    await page.keyboard.press('Enter');
    await at(16/24);
    await l('.rb-prev').click();
    await at(15/24);
    await shot('video');
    await l('.rb-position').click();
    await l('.rb-jump').fill('100');
    await page.keyboard.press('Enter');
    assert.ok(await l('.rb-jump:invalid').isVisible());
    await page.keyboard.press('Escape');
    assert.ok(await divider.isVisible());
    await at(15/24);
    await l('.rb-scrub').focus();
    await page.keyboard.press('End');
    await at(47/24);
    assert.ok(await l('.rb-next').isDisabled());
    await l('.rb-prev').click();
    await page.click('.rb-transport .rb-go');
    await at(47/24);
    await l('.rb-transport .rb-go').evaluate(button=>{button.click();button.click();button.click();});
    await page.waitForFunction(()=>[...document.querySelectorAll('.rb-frame video')].every(v=>!v.paused&&v.currentTime>.05));
    await page.click('.rb-wipe-switch');
    await page.click('.rb-transport .rb-go');
    const state=await videoState();
    assert.ok(state.every(([t,p])=>p&&Math.abs(t-state[0][0])<.002));
    assert.ok(await l('.rb-replace').first().isDisabled());
    assert.match(await l('.rb-target').textContent(),/灯塔/);
    await page.click('.rb-replace:enabled');
    await l('#resultBoard').waitFor({state:'detached'});
    assert.equal(await page.evaluate(()=>window.chosen),'节点 02 · V4');

    await show(['still','still'],true);
    await page.click('.rb-wipe-switch');
    await l('.rb-controls input').focus();
    await page.keyboard.press('End');
    await move(.2);await page.mouse.down();await move(.33);await page.mouse.up();
    const transforms=await l('.rb-frame img').evaluateAll(els=>els.map(e=>e.style.transform||getComputedStyle(e).transform));
    assert.equal(transforms[0],transforms[1]);assert.notEqual(transforms[0],'none');
    assert.equal(await divider.getAttribute('aria-valuenow'),'50');
    await page.setViewportSize({width:390,height:760});
    await shot('mobile');
    assert.ok(await l('.rb-columns').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await page.click('.rb-blind');
    await page.click('.rb-wipe-switch');
    assert.ok(await divider.isHidden());
    await close();

    await show(['fast','slow'],true,{url:'/lighthouse.mp4',time:.75});
    await at(.75);
    assert.equal(await l('.rb-position').textContent(),'19 / 48 帧');
    await page.click('.rb-wipe-switch');
    await shot('phone-film');
    assert.ok(await l('.rb-review').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await close();
    await page.setViewportSize({width:1330,height:850});
    await show(['slow','fast'],true,{url:'/lighthouse.mp4',time:3.5});
    await at(47/24);
    await close();
    await show(['fast','slow'],true,{url:'/other.mp4',time:.75});
    await page.waitForFunction(()=>document.querySelector('.rb-scrub')?.max==='48');
    await at(0);
    await close();
    await show(['fast','slow','fast','slow'],true);
    assert.equal(await l('.rb-wipe-switch').count(),0);
    await l('.rb-transport .rb-go').click();
    await page.waitForFunction(()=>[...document.querySelectorAll('.rb-frame video')].every(v=>!v.paused&&v.currentTime>.1));
    await page.evaluate(()=>window.oldPlayers=[...document.querySelectorAll('.rb-frame video')]);
    await page.keyboard.press('Escape');
    assert.ok(await page.evaluate(()=>window.oldPlayers.every(v=>v.paused&&!v.hasAttribute('src'))));
    await close();
    await show(['still','slow']);
    assert.equal(await l('.rb-wipe-switch').count(),0);
    await close();
    await show(['fast','missing']);
    await page.waitForSelector('.rb-frame.rb-missing');
    assert.ok(await l('.rb-transport .rb-go').isDisabled());
    await close();
    assert.deepEqual(errors,[]);
    console.log('PASS A/B wipe, pan, keys, 12/24 fps, exact seek, replacement, mobile, four players and teardown');
  }catch(e){
    console.log(await videoState(),errors);
    await shot('failure');throw e;
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
