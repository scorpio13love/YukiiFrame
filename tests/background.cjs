/** Browser orchestration with a real project store and a simulated background queue. */
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {chromium}=require('playwright');

const key=()=>randomUUID().replaceAll('-','');
const old=key(),fresh=key(),child=key();
const image=id=>'/outputs/'+id+'.png';
const params=(prompt,seed)=>({prompt,seed,model_id:'offline',steps:4,width:512,height:512});
const title='后台版本回归';

function canvas(){
  const prior={id:old,kind:'image',url:image(old),name:'Older take'};
  const base={type:'gen',model:'offline',size:'512x512',steps:4,strength:.65};
  return {schema:2,assets:[prior],groups:[],pending:{},view:null,timeline:null,nodes:[
    {id:'sceneText',type:'text',x:0,y:0,prompt:'old'},
    {...base,id:'sceneGen',x:355,y:0,seed:11,versions:[{...prior,params:params('old',11)}]},
    {id:'sceneResult',type:'result',x:740,y:0,pinned:null},
    {id:'shotText',type:'text',x:740,y:450,prompt:'twilight'},
    {...base,id:'shotGen',x:1110,y:0,seed:22,versions:[]},
    {id:'shotResult',type:'result',x:1490,y:0,pinned:null},
  ],edges:[
    {id:'a',from:'sceneText',to:'sceneGen',port:'text'},
    {id:'b',from:'sceneGen',to:'sceneResult',port:'result'},
    {id:'c',from:'sceneResult',to:'shotGen',port:'image'},
    {id:'d',from:'shotText',to:'shotGen',port:'text'},
    {id:'e',from:'shotGen',to:'shotResult',port:'result'},
  ]};
}

function details(run,includeResults){
  const done=run.status==='done';
  const steps=run.steps.map((id,i)=>{
    const current=!i&&run.status==='running';
    const row={id,title:i?'图生图':'文生图',video:false,count:1,completed:done?1:0,
      status:done?'done':current?'running':'waiting',progress:done?1:current?.5:0};
    if(includeResults){
      const jobId=i?child:fresh;
      const settings=i?{...params('twilight',22),url:image(fresh),strength:.65}:params('forest',11);
      const job={...settings,id:jobId,image_url:image(jobId),video_url:null,
        mode:i?'img2img':'txt2img',status:'done',progress:1};
      row.results=done?[{job,params:settings}]:[];
    }
    return row;
  });
  return {...run,steps,title,available:done?2:0,error:''};
}

(async()=>{
  const baseURL=process.env.YUKII_URL;
  assert.ok(baseURL&&/^http:\/\/127\.0\.0\.1:\d+$/.test(baseURL)&&new URL(baseURL).port!=='7821',
    'Use the isolated tools/test_browser.py server');
  const browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-gpu']});
  const page=await browser.newPage({baseURL,viewport:{width:1700,height:980},serviceWorkers:'block'});
  page.setDefaultTimeout(10000);
  const errors=[],submissions=[],events=[];
  page.on('pageerror',e=>errors.push(e.message));
  let run,blockWrite=false;
  async function project(id){
    const res=await page.request.get('/api/projects/'+id);
    assert.equal(res.status(),200);
    return res.json();
  }
  async function save(){
    await page.click('#saved');
    await page.waitForFunction(()=>document.querySelector('#saved').textContent==='本机已保存');
    return project(new URL(page.url()).searchParams.get('project'));
  }
  try{
    const created=await page.request.post('/api/projects',{data:{title,document:canvas()}});
    assert.equal(created.status(),201,await created.text());
    const owner=await created.json();
    const png=await page.evaluate(()=>['red','green','blue'].map(color=>{
      const canvas=document.createElement('canvas');
      canvas.width=canvas.height=16;
      const ctx=canvas.getContext('2d');
      ctx.fillStyle=color;
      ctx.fillRect(0,0,16,16);
      return canvas.toDataURL().split(',')[1];
    }));
    await page.route('**/outputs/*.png',route=>{
      const i=[old,fresh,child].findIndex(id=>image(id)===new URL(route.request().url()).pathname);
      if(i===-1)return route.abort();
      return route.fulfill({contentType:'image/png',body:Buffer.from(png[i],'base64')});
    });
    await page.route('**/api/models**',route=>route.fulfill({json:{
      models:[{id:'offline',name:'Offline SD',kind:'SD',ready:true,capability:'image'}],
      gpu:{name:'Offline test',free_mb:0,total_mb:0}
    }}));
    await page.route('**/api/jobs**',route=>{
      if(route.request().method()==='GET')return route.continue();
      errors.push('Unexpected foreground job');
      return route.abort();
    });
    await page.route('**/api/projects/'+owner.id,route=>{
      if(blockWrite&&route.request().method()==='PUT'){
        events.push('write rejected');
        return route.fulfill({status:503,json:{error:'测试保存失败'}});
      }
      return route.continue();
    });
    await page.route('**/api/runs**',async route=>{
      const req=route.request(),method=req.method(),path=new URL(req.url()).pathname;
      if(path==='/api/runs'&&method==='GET')return route.fulfill({json:{runs:run?[details(run,false)]:[]}});
      if(path==='/api/runs'&&method==='POST'){
        const body=req.postDataJSON();
        submissions.push(body);
        run={...body,status:'paused',created_at:Date.now()/1000,collected:false};
        events.push('submit');
        return route.abort('failed'); // Accepted, but its HTTP receipt was lost.
      }
      const root='/api/runs/'+run?.id;
      if(path===root&&method==='GET'){
        events.push('read '+run.id);
        return route.fulfill({json:details(run,true)});
      }
      if(path===root+'/resume'&&method==='POST'){
        events.push('resume');
        run.status='running';
        return route.fulfill({json:details(run,true)});
      }
      if(path===root+'/collect'&&method==='POST'){
        events.push('collect');
        const stored=await project(owner.id);
        if(![fresh,child].every(id=>stored.document.assets.some(a=>a.url===image(id)))){
          errors.push('Acknowledgement before saving to the original project');
          return route.fulfill({status:409,json:{error:'项目尚未写入'}});
        }
        run.collected=true;
        return route.fulfill({json:details(run,true)});
      }
      errors.push(method+' '+path);
      return route.fulfill({status:404,json:{error:'Unexpected run request'}});
    });

    await page.goto('/?project='+owner.id,{waitUntil:'networkidle'});
    await page.fill('#sceneText textarea','forest');
    await page.click('#sceneGen h2');
    await page.click('#shotGen h2',{modifiers:['Shift']});
    await page.click('#selection .run-selection');
    const plan=page.locator('#runPlan[open]');
    assert.equal(await plan.locator('.rp-step[data-run=true]').count(),2);
    const lookup=page.waitForResponse(r=>/\/api\/runs\/[a-f0-9]{32}$/.test(r.url()));
    await plan.locator('.rp-background').click();
    await lookup;
    await page.waitForSelector('#background .bg-badge:visible');
    assert.equal(submissions.length,1);
    assert.match(run.id,/^[a-f0-9]{32}$/);
    assert.deepEqual(events,['submit','read '+run.id]);
    const submitted=await project(owner.id);
    assert.equal(submitted.document.nodes.find(n=>n.id==='sceneText').prompt,'forest');
    assert.deepEqual(submissions[0],{id:run.id,project_id:owner.id,version:submitted.version,
      targets:['sceneGen','shotGen'],steps:['sceneGen','shotGen']});
    await page.click('#background');
    const card=page.locator('.bg-run[data-id="'+run.id+'"]');
    await card.locator('.bg-resume').click();
    await card.locator('.bg-status').filter({hasText:'运行中'}).waitFor();
    assert.ok(await card.locator('.bg-cancel').isVisible());
    assert.equal(await card.locator('.bg-step').count(),2);
    assert.equal(events.at(-1),'resume');
    await page.click('.bg-close');

    // Edit and lock after submission, then open another project. Collection
    // must merge into the current saved revision of the originating canvas.
    await page.fill('#sceneText textarea','after submission');
    await page.click('#sceneResult .version');
    const edited=await save();
    assert.equal(edited.document.nodes.find(n=>n.id==='sceneResult').pinned,old);
    await page.click('#projects');
    await page.getByRole('button',{name:'空白项目',exact:true}).click();
    await page.waitForSelector('#empty:visible');
    await page.fill('#title','不应收到后台版本');
    const other=await save();
    assert.notEqual(other.id,owner.id);
    run.status='done';
    await page.click('#background');
    const collect=card.locator('.bg-collect');
    await collect.waitFor();
    assert.equal(await card.locator('.bg-here').isVisible(),false);
    blockWrite=true;
    await collect.click();
    await page.locator('.bg-warning').filter({hasText:'测试保存失败'}).waitFor();
    assert.equal(new URL(page.url()).searchParams.get('project'),owner.id);
    assert.equal(run.collected,false);
    assert.ok(events.includes('write rejected')&&!events.includes('collect'));
    assert.deepEqual((await project(owner.id)).document,edited.document);
    blockWrite=false;
    await collect.click();
    await card.locator('.bg-available').filter({hasText:'已收取 2'}).waitFor();
    assert.equal(events.filter(e=>e==='collect').length,1);
    assert.equal(await collect.isVisible(),false);
    await page.click('.bg-close');
    const merged=await save(), doc=merged.document;
    assert.equal(merged.id,owner.id);
    assert.deepEqual(doc.assets.map(a=>a.id),[old,fresh,child]);
    assert.equal(doc.nodes.find(n=>n.id==='sceneText').prompt,'after submission');
    const gen=doc.nodes.find(n=>n.id==='sceneGen');
    assert.deepEqual(gen.versions.map(v=>v.id),[old,fresh]);
    assert.equal(gen.versions.at(-1).params.prompt,'forest');
    assert.equal(doc.nodes.find(n=>n.id==='sceneResult').pinned,old);
    assert.equal(await page.getAttribute('#sceneResult [data-ui=result]','src'),image(old));
    const downstream=doc.nodes.find(n=>n.id==='shotGen').versions;
    assert.equal(downstream.length,1);
    assert.equal(downstream[0].params.url,image(fresh));
    assert.equal(await page.getAttribute('#shotResult [data-ui=result]','src'),image(child));
    assert.deepEqual(doc.pending,{});
    await page.click('#undo');
    assert.deepEqual((await save()).document.nodes,edited.document.nodes);
    assert.deepEqual((await project(owner.id)).document.assets,edited.document.assets);
    assert.deepEqual((await project(other.id)).document,other.document);
    assert.equal(submissions.length,1);
    assert.deepEqual(errors,[]);
    console.log('PASS background receipt recovery, resume, cross-project collection, save failure and undo');
  }catch(error){
    console.error('Background',events,errors,await page.textContent('#notice',{timeout:300}).catch(()=>''));
    throw error;
  }finally{await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1});
