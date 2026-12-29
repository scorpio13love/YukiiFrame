/** Standalone minimap tests. Local Playwright responses, no model or server. */
const assert=require('node:assert/strict');
const path=require('node:path');
const {chromium}=require('playwright');

(async()=>{
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
    const page=await browser.newPage({viewport:{width:1280,height:840},deviceScaleFactor:2});
    page.setDefaultTimeout(4000);
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.route('**/*',route=>{
      const url=new URL(route.request().url());
      if(url.origin!=='http://localhost')return route.abort();
      if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:
        '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/studio.css">'+
        '<link rel="stylesheet" href="/navigator.css"><main id="canvas"><div id="minimap"></div></main>'});
      const file=url.pathname.slice(1);
      if(!['studio.css','navigator.css','navigator.js'].includes(file))return route.abort();
      return route.fulfill({path:path.join(__dirname,'..','web',file)});
    });
    const plane=page.locator('#minimap canvas'),toggle=page.locator('#minimap button');
    const ready=()=>page.evaluate(()=>new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(ok))));
    const open=async()=>{
      await page.goto('http://localhost/');
      await page.evaluate(async()=>{
        const {createNavigator}=await import('/navigator.js');
        const host=document.getElementById('minimap'),parent=host.parentElement;
        window.scene={
          nodes:['text','gen','result','asset','gen'].map((type,i)=>({
            id:String(i),type,video:i===4,x:80+190*i,y:140,width:116,height:130})),
          edges:[{from:'0',to:'1',port:'text'},{from:'1',to:'2',port:'result'}],
          groups:[{ids:['0','1']}],selected:new Set(['2']),
          view:{x:0,y:0,k:1},width:parent.clientWidth,height:parent.clientHeight
        };
        window.events=[];
        for(const key of ['pointerdown','pointermove','pointerup','click','dblclick','contextmenu','wheel','keydown']){
          parent.addEventListener(key,e=>{if(host.contains(e.target))events.push(key);});
        }
        window.moves=[];
        window.overview=createNavigator({host,onMove(x,y,done){
          moves.push([x,y,done]);
          scene.view.x=scene.width/2-x*scene.view.k;
          scene.view.y=scene.height/2-y*scene.view.k;
          overview.update(scene);
        }});
        overview.update(scene);
        window.initial=host.querySelector('canvas');
        window.pixels=()=>{
          const {width,height}=initial,raw=initial.getContext('2d').getImageData(0,0,width,height).data;
          const tones=new Set();
          let sum=0;
          for(let i=0;i<raw.length;i+=4){
            if(!raw[i+3])continue;
            tones.add([raw[i],raw[i+1],raw[i+2]].join());
            sum=(sum*31+raw[i]+2*raw[i+1]+raw[i+2]+raw[i+3])>>>0;
          }
          return {count:tones.size,sum};
        };
      });
      await ready();
    };
    await open();
    assert.equal(await toggle.getAttribute('aria-expanded'),'true');
    const rect=await plane.boundingBox(),center={x:rect.x+rect.width/2,y:rect.y+rect.height/2};
    assert.equal(await plane.evaluate(el=>el.width),rect.width*2);
    assert((await page.evaluate(()=>pixels())).count>15);
    const changed=async fn=>{
      const before=await page.evaluate(()=>pixels().sum);
      await page.evaluate(fn);await ready();
      assert.notEqual(before,await page.evaluate(()=>pixels().sum));
    };
    await changed(()=>{scene.selected.clear();overview.update(scene);});
    await changed(()=>{scene.groups=[];overview.update(scene);});
    await changed(()=>{scene.edges=[];overview.update(scene);});
    await page.evaluate(()=>{
      window.renders=0;
      const ctx=initial.getContext('2d'),clear=ctx.clearRect.bind(ctx);
      ctx.clearRect=(...args)=>{window.renders++;clear(...args);};
      for(let i=0;i<100;i++)overview.update(scene);
    });
    await ready();
    assert.equal(await page.evaluate(()=>renders),1);
    const scale=Math.min((rect.width-16)/1280,(rect.height-16)/778);
    await page.mouse.move(center.x+8,center.y);
    await page.mouse.down();
    await page.mouse.move(center.x+32,center.y+10,{steps:6});
    await page.mouse.up();await ready();
    const moved=await page.evaluate(()=>moves);
    const last=moved.at(-1);
    assert(moved.some(([, ,done])=>done===false));
    assert.equal(moved.filter(([, ,done])=>done).length,1);
    assert(Math.abs(last[0]-(640+24/scale))<.01);
    assert(Math.abs(last[1]-(389+10/scale))<.01);
    await page.evaluate(()=>{scene.view.x=scene.view.y=0;overview.update(scene);});
    await ready();
    await page.mouse.click(center.x-16,center.y-8);
    const click=await page.evaluate(()=>moves.at(-1));
    assert(Math.abs(click[0]-(640-16/scale))<.01);
    assert(Math.abs(click[1]-(389-8/scale))<.01);
    await plane.focus();await page.keyboard.press('ArrowRight');
    assert(Math.abs((await page.evaluate(()=>moves.at(-1)[0]))-click[0]-256)<.01);
    await page.mouse.wheel(0,120);
    await plane.click({button:'right'});
    await plane.dblclick();
    await ready();
    assert.deepEqual(await page.evaluate(()=>events),[]);
    assert(await page.evaluate(()=>initial===document.querySelector('#minimap canvas')));
    await toggle.click();
    await plane.waitFor({state:'hidden'});
    await open();
    assert.equal(await toggle.getAttribute('aria-expanded'),'false');
    await toggle.click();
    await plane.waitFor();
    await page.setViewportSize({width:375,height:760});
    await open();
    assert.equal(await toggle.getAttribute('aria-expanded'),'false');
    await toggle.click();
    await plane.waitFor();
    const narrow=await plane.boundingBox();
    assert(narrow.x>0&&narrow.x+narrow.width<=375&&narrow.y+narrow.height<=760-62);
    await page.setViewportSize({width:1280,height:840});
    await open();
    assert.equal(await toggle.getAttribute('aria-expanded'),'true');
    await page.evaluate(()=>{
      scene.nodes.push({id:'x',x:1040,y:635,width:130,height:138,type:'gen'});
      overview.update(scene);
    });
    await ready();
    assert.equal(await toggle.getAttribute('aria-expanded'),'false');
    await page.evaluate(()=>{scene.nodes.length=0;overview.update(scene);});
    await ready();
    assert.equal(await toggle.isVisible(),false);
    assert.deepEqual(errors,[]);
    console.log('Minimap projection, rendering, navigation, event isolation, collapsed preferences and narrow layouts OK');
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
