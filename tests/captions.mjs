import test from 'node:test';
import assert from 'node:assert/strict';
import '../web/captions.js';

const {validate,parseSrt,toSrt,draw,images}=globalThis.YukiiCaptions;
const cue=(props={})=>({id:'s',start:0,end:1,text:'字幕',position:'bottom',style:'plain',...props});
const list=n=>Array.from({length:n},(_,i)=>cue({id:String(i),start:i,end:i+1}));

test('SRT decoding accepts Windows Unicode and legacy Chinese files without replacing broken text',()=>{
  const {decodeSrt}=globalThis.YukiiCaptions;
  const prefix='1\r\n00:00:00,000 --> 00:00:01,000\r\n';
  const srt=prefix+'中文';
  for(const data of [Buffer.from(srt), Buffer.from('\ufeff'+srt),
    Buffer.from('\ufeff'+srt,'utf16le'),Buffer.from('\ufeff'+srt,'utf16le').swap16(),
    Buffer.concat([Buffer.from(prefix),Buffer.from([0xd6,0xd0,0xce,0xc4])])]){
    assert.equal(decodeSrt(data),srt);
    assert.equal(parseSrt(decodeSrt(data))[0].text,'中文');
  }
  for(const bytes of [[0xff],[0xff,0xfe,1],[0xef,0xbb,0xbf,0xd6,0xd0]]){
    assert.throws(()=>decodeSrt(Uint8Array.from(bytes)),/编码/);
  }
});

test('optional track, strict fields, unique ids and maximum cue count',()=>{
  validate();
  validate([]);
  validate(list(64));
  assert.equal(toSrt(),'');
  assert.deepEqual(images({}),[]);
  const {style,...missing}=cue();
  for(const bad of [null,{},'s',[null],[missing],[{...missing,extra:style}],[cue({extra:''})],list(65),
    [cue(),cue({start:1,end:2})]])assert.throws(()=>validate(bad),/字幕/);
  for(const id of [0,null,'',' \u3000','x\n','x\u0085','\ud800','🎬'.repeat(65)])
    assert.throws(()=>validate([cue({id})]),/编号/);
  validate([cue({id:'🎬'.repeat(64),text:'🌄'.repeat(100)})]);
});

test('plain text counts Unicode code points, including the line separator',()=>{
  for(const style of ['plain','box','gold'])for(const position of ['top','middle','bottom'])
    validate([cue({position,style,text:'🌄'.repeat(98)+'\n天'})]);
  for(const text of [null,1,'','\u3000','一\n','一\n  ','\n二','三\n行\n字','\udfff','a\ud800',
    'a\tb','a\rb','a\0','a\x1f','a\x7f','a\x9f','🌄'.repeat(99)+'\n天'])
    assert.throws(()=>validate([cue({text})]),/字符/);
  for(const props of [{style:'white'},{style:['plain']},{position:'constructor'},{position:['top']}])
    assert.throws(()=>validate([cue(props)]),/样式或位置/);
});

test('half-open intervals use integer milliseconds with floating point tolerance',()=>{
  validate([cue({end:.1+.2}),cue({id:'b',start:.3,end:.35}),cue({id:'c',start:1.001,end:1.051}),
    cue({id:'d',start:599.95,end:600})]);
  for(const props of [{start:'0'},{start:false},{start:-.001},{end:NaN},{end:Infinity},{end:600.001},
    {end:.049},{start:.00001},{start:.00100001},{start:1},{start:2}])
    assert.throws(()=>validate([cue(props)]),/字幕/);
  assert.throws(()=>validate(list(2).reverse()),/排序/);
  assert.throws(()=>validate([cue(),cue({id:'b',start:.999,end:2})]),/重叠/);
});

test('SRT reads BOM and CRLF, preserves literal markup and generates fresh ids',()=>{
  const srt='1\r\n00:00:59,999 --> 00:01:00,049\r\n<b>夜色</b>\r\n  ✨ < & >  \r\n\r\n'+
    '2\r\n00:09:59,950 --> 00:10:00,000\r\n尾声\r\n';
  const cues=parseSrt('\uFEFF'+srt);
  const expected=[cue({id:cues[0].id,start:59.999,end:60.049,text:'<b>夜色</b>\n  ✨ < & >  '}),
    cue({id:cues[1].id,start:599.95,end:600,text:'尾声'})];
  assert.deepEqual(cues,expected);
  assert.equal(toSrt(cues),srt);
  assert.notEqual(cues[0].id,parseSrt(srt)[0].id);
  assert.equal(toSrt(parseSrt(srt.replaceAll('\r','').replaceAll(',','.').trimEnd())),srt);
  assert.equal(toSrt(parseSrt(toSrt(list(64)))),toSrt(list(64)));
});

test('malformed SRT and invalid export data fail before producing partial output',()=>{
  const first='1\n00:00:00,000 --> 00:00:01,000\n一\n\n';
  for(const bad of [null,'','\uFEFF\r\n','1','1\n00:00:00,000\n字','00:00:00,000 --> 00:00:01,000',
    '00:00:00,0010 --> 00:00:01,000\n字','00:60:00,000 --> 00:00:01,000\n字',
    '00:00:00,000 --> 00:00:60,000\n字','00:00:00,000 --> 00:10:00,001\n字',first+first,
    first+'2\n00:00:01,000 --> 00:00:02,000\n一\n二\n三',first.repeat(65)])
    assert.throws(()=>parseSrt(bad),/字幕/);
  assert.throws(()=>toSrt([cue({end:NaN})]),/字幕/);
  assert.throws(()=>images({captions:[cue({text:''})]}),/字幕/);
});

test('preview caches painted pixels, reacts to edits, clears gaps and scales the strip',()=>{
  const painted=[];
  const ctx={
    measureText:text=>({width:text.length*100,actualBoundingBoxLeft:0,actualBoundingBoxRight:text.length*100,
      actualBoundingBoxAscent:80,actualBoundingBoxDescent:20}),
    translate(){},scale(){},beginPath(){},roundRect(){},fill(){},strokeText(){},fillText(text){painted.push(text);}
  };
  const canvas={style:{},getContext:()=>ctx};
  const caption=cue({position:'top'});
  draw(canvas,caption,3840,2160);
  assert.deepEqual([canvas.width,canvas.height],[1280,158]);
  assert.deepEqual(canvas.style,{width:'100%',height:'22%',position:'absolute',left:'0',
    top:'0%',pointerEvents:'none'});
  draw(canvas,{...caption},3840,2160);
  assert.deepEqual(painted,['字幕']);
  Object.assign(caption,{text:'第 1 行\n第 2 行',position:'middle',style:'box'});
  draw(canvas,caption,3840,2160);
  assert.equal(canvas.style.top,'39%');
  assert.deepEqual(painted,['字幕','第 1 行','第 2 行']);
  caption.position='bottom';
  draw(canvas,caption,1080,1920);
  assert.deepEqual([canvas.width,canvas.height,canvas.style.top],[720,282,'78%']);
  draw(canvas,null,1080,1920);
  draw(canvas,caption,1080,1920);
  assert.equal(painted.length,7);
  draw(canvas,caption,256,256);
  assert.deepEqual([canvas.width,canvas.height],[256,56]);
  assert.throws(()=>draw(canvas,caption,0,256),/尺寸/);
});
