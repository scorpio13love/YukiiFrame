/** A lone local SRT goes through the real launcher and an isolated editor. */
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {chromium}=require('playwright');
const {YUKII_URL:baseURL,YUKII_PYTHON:python}=process.env;

const lines=Array.from({length:30},(_,i)=>'海岸 '+(i+1)+(i===0||i===29?'\nCoast':''));
const prompts=lines.map(line=>line.replace('\n',' '));

function launch(){
  assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(baseURL)&&new URL(baseURL).port!=='7821',
    'Use the isolated server from tools/test_browser.py');
  const srt=lines.map((text,i)=>{
    const time='00:00:'+String(i).padStart(2,'0');
    return [i+1,time+',125 --> '+time+',750',text].join('\n');
  }).join('\n\n');
  // Only substitute the window opener. The launcher reads a real file,
  // creates the project, then loses access to the file before Chrome opens.
  const output=execFileSync(python,['-B','-X','utf8','-c',[
    'import launch, sys, tempfile',
    'from pathlib import Path',
    'from unittest.mock import patch',
    'launch.PORT=int(sys.argv[1])',
    'launch.URL="http://127.0.0.1:"+sys.argv[1]+"/"',
    'with tempfile.TemporaryDirectory(prefix="yukii-story-") as folder:',
    ' launch.BASE=Path(folder)',
    ' path=launch.BASE/"私人 台本.SRT"',
    ' path.write_bytes(sys.stdin.buffer.read())',
    ' with patch.object(launch,"open_studio") as opener:',
    '  if launch.main(["--browser",str(path)]) != 0: sys.exit(1)',
    '  opener.assert_called_once()',
    '  print(opener.call_args.args[1])',
  ].join('\n'),new URL(baseURL).port],{input:'\uFEFF'+srt.replaceAll('\n','\r\n'),
    encoding:'utf8',windowsHide:true,timeout:30000});
  const url=new URL(output.trim().split('\n').at(-1));
  const id=url.searchParams.get('project');
  assert.match(id,/^[a-f0-9]{32}$/);
  assert.equal(url.href,baseURL+'/?project='+id+'&storyboard=1');
  return {url,id};
}

(async()=>{
  const {url,id}=launch();
  const browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-gpu']});
  try{
    const page=await browser.newPage({baseURL,viewport:{width:1620,height:1000},serviceWorkers:'block'});
    page.setDefaultTimeout(10000);
    const errors=[],jobs=[];
    page.on('pageerror',error=>errors.push(error.message));
    page.on('request',request=>{
      const path=new URL(request.url()).pathname;
      if(request.method()==='POST'&&/^\/api\/(jobs|runs)(\/|$)/.test(path))jobs.push(path);
    });
    const dialog=page.locator('#storyboard[open]');
    const ui=key=>dialog.locator('.sb-'+key);
    const protectedDraft=()=>page.evaluate(()=>
      !window.dispatchEvent(new Event('beforeunload',{cancelable:true})));
    async function read(){
      const response=await page.request.get('/api/projects/'+id);
      assert.equal(response.status(),200);
      const project=await response.json();
      assert.equal(project.title,'字幕分镜');
      assert.doesNotMatch(JSON.stringify(project.document),/yukii-story-|私人 台本/);
      return project.document;
    }
    async function close(action){
      await ui(action).click();
      await dialog.waitFor({state:'hidden'});
      await page.click('#saved');
      await page.waitForFunction(()=>document.querySelector('#saved').textContent==='本机已保存');
      return read();
    }
    async function visit(link,opening){
      if(link)await page.goto(link.href,{waitUntil:'networkidle'});
      else await page.reload({waitUntil:'networkidle'});
      assert.equal(await page.inputValue('#title'),'字幕分镜');
      const params=new URL(page.url()).searchParams;
      assert.equal(params.get('project'),id);
      assert.ok(!params.has('storyboard'));
      assert.ok(await page.locator('#roughcut[open]').isHidden());
      if(!opening)return assert.ok(await dialog.isHidden());
      await dialog.waitFor();
      assert.equal(await ui('lines').inputValue(),prompts.slice(0,24).join('\n'));
      assert.ok(await ui('write').isDisabled());
      assert.equal(await protectedDraft(),false,'Project subtitles are already saved');
    }

    const source=await read(),original=source.timeline;
    assert.deepEqual([source.nodes,source.edges,source.groups,source.assets,original.clips,original.audio],
      [[],[],[],[],[],[]]);
    assert.deepEqual(original.captions.map(c=>[c.start,c.end,c.text]),lines.map((text,i)=>[i+.125,i+.75,text]));
    await visit(url,true);
    await ui('lines').fill('尚未完成的提示词');
    assert.equal(await protectedDraft(),true);
    const cancelled=await close('cancel');
    assert.deepEqual(cancelled.timeline,original);
    assert.deepEqual(cancelled.nodes,[]);
    await visit(null,false);

    await visit(url,true);
    await ui('first').selectOption({value:'24'});
    assert.equal(await ui('last').inputValue(),'29');
    assert.equal(await ui('lines').inputValue(),prompts.slice(24).join('\n'));
    assert.equal(await protectedDraft(),false);
    const shots=prompts.slice(24);
    shots[0]='俯瞰海岸，清晨';
    await ui('lines').fill(shots.join('\n'));
    assert.equal(await protectedDraft(),true);
    const board=await close('apply');
    assert.deepEqual(board.nodes.filter(n=>n.type==='text').map(n=>n.prompt),shots);
    assert.deepEqual(board.timeline,original);
    assert.deepEqual(board.assets,[]);
    assert.deepEqual(board.pending,{});
    await visit(null,false);
    assert.equal(await page.locator('.node.gen').count(),shots.length);

    // A stale launch falls back to a project that also has subtitles. The
    // one-shot request must not open its script or survive another refresh.
    const missing=new URL(url);
    missing.searchParams.set('project','0'.repeat(32));
    await visit(missing,false);
    await visit(null,false);
    const restored=await read();
    assert.deepEqual(restored.nodes,board.nodes);
    assert.deepEqual(restored.timeline,original);
    assert.deepEqual(jobs,[]);
    assert.deepEqual(errors,[]);
    console.log('PASS SRT-only desktop launch, draft protection, six-shot range, refresh and stale link');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
