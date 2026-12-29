// Plain-text subtitles. Both preview and export use the same transparent strip.
globalThis.YukiiCaptions=(()=>{
  'use strict';
  const tops={top:'0%',middle:'39%',bottom:'78%'};
  const fields=['id','start','end','text','position','style'];
  const controls=/[\x00-\x09\x0b-\x1f\x7f-\x9f\ud800-\udfff]/u;
  const milliseconds=seconds=>Math.round(seconds*1000);
  // First included frame at the start, first excluded frame at the end.
  // Keep integer milliseconds through multiplication, as in render._caption_track.
  const frameAt=(seconds,fps)=>Math.ceil(milliseconds(seconds)*fps/1000);
  function validate(captions=[]){
    if(!Array.isArray(captions)||captions.length>64)throw Error('字幕轨最多支持 64 条字幕');
    const ids=new Set();
    let previous=0;
    for(const cue of captions){
      if(!cue||typeof cue!=='object'||Array.isArray(cue)||Object.keys(cue).length!==fields.length||
         fields.some(key=>!Object.hasOwn(cue,key)))throw Error('字幕字段不完整或包含未知字段');
      const {id,text,style,position,start,end}=cue;
      if(typeof id!=='string'||!id.trim()||id.length>128||Array.from(id).length>64||ids.has(id)||
         controls.test(id)||id.includes('\n'))throw Error('字幕编号无效或重复');
      ids.add(id);
      if(typeof text!=='string'||text.length>200||Array.from(text).length>100||controls.test(text)||
         text.split('\n').some((line,i)=>i>1||!line.trim())){
        throw Error('字幕最多 100 个字符、两行，每行不能为空，不能含控制字符');
      }
      if(typeof position!=='string'||!Object.hasOwn(tops,position)||!['plain','box','gold'].includes(style)){
        throw Error('字幕样式或位置无效');
      }
      for(const seconds of [start,end]){
        if(!Number.isFinite(seconds)||seconds<0||seconds>600||
           Math.abs(seconds*1000-milliseconds(seconds))>1e-6){
          throw Error('字幕时间应在 0 至 600 秒之间，精确到毫秒');
        }
      }
      if(milliseconds(start)<previous||milliseconds(end)-milliseconds(start)<50){
        throw Error('字幕须按时间排序且不重叠，时长至少 0.05 秒');
      }
      previous=milliseconds(end);
    }
  }

  function parseTime(value,index){
    const match=/^(\d{2}):([0-5]\d):([0-5]\d)[,.](\d{3})$/.exec(value.trim());
    if(!match)throw Error('第 '+index+' 条字幕时间格式无效，请使用 00:00:00,000');
    const [,hours,minutes,seconds,ms]=match.map(Number);
    return (hours*3600000+minutes*60000+seconds*1000+ms)/1000;
  }
  function decodeSrt(buffer){
    const bytes=new Uint8Array(buffer);
    const [a,b,c]=bytes;
    const encoding=a===0xff&&b===0xfe?'utf-16le':a===0xfe&&b===0xff?'utf-16be':
      a===0xef&&b===0xbb&&c===0xbf?'utf-8':null;
    // Respect an explicit BOM. For older Chinese editors try the GB family
    // only when strict UTF-8 decoding fails, never after a parsing error.
    for(const name of encoding?[encoding]:['utf-8','gb18030']){
      try{return new TextDecoder(name,{fatal:true}).decode(bytes);}catch{}
    }
    throw Error('无法读取字幕编码，请另存为 UTF-8 后导入');
  }

  async function readSrt(file){
    if(file.size>1024*1024)throw Error('SRT 字幕文件不能超过 1 MiB');
    return parseSrt(decodeSrt(await file.arrayBuffer()));
  }

  function parseSrt(text){
    if(typeof text!=='string')throw Error('请输入 SRT 字幕文本');
    const captions=[];
    let block=[];
    function flush(){
      if(!block.length)return;
      if(captions.length>=64)throw Error('字幕轨最多支持 64 条字幕');
      const index=captions.length+1;
      const timing=/^\d+$/.test(block[0].trim())?1:0;
      const times=block[timing]?.split('-->');
      if(times?.length!==2)throw Error('第 '+index+' 条字幕缺少 SRT 时间范围');
      captions.push({
        id:crypto.randomUUID(),start:parseTime(times[0],index),end:parseTime(times[1],index),
        text:block.slice(timing+1).join('\n'),position:'bottom',style:'plain'
      });
      block=[];
    }
    for(const line of text.replace(/^\uFEFF/,'').replaceAll('\r\n','\n').split('\n')){
      if(!line.trim())flush();
      else block.push(line);
    }
    flush();
    if(!captions.length)throw Error('未读取到 SRT 字幕');
    validate(captions);
    return captions;
  }

  function formatTime(seconds){
    const ms=milliseconds(seconds);
    const pair=n=>String(n).padStart(2,'0');
    return '00:'+pair(Math.floor(ms/60000))+':'+pair(Math.floor(ms/1000)%60)+','+String(ms%1000).padStart(3,'0');
  }
  function toSrt(captions=[]){
    validate(captions);
    return captions.map(({start,end,text},i)=>
      (i+1)+'\r\n'+formatTime(start)+' --> '+formatTime(end)+'\r\n'+text.replaceAll('\n','\r\n')+'\r\n'
    ).join('\r\n');
  }

  // Wrap a long single line for display only. Never split a grapheme or change SRT text.
  const segmenter=typeof Intl.Segmenter==='function'?new Intl.Segmenter(undefined,{granularity:'grapheme'}):null;
  function wrap(line){
    const units=segmenter?Array.from(segmenter.segment(line),s=>s.segment):Array.from(line);
    if(units.length<2)return [line];
    let at=Math.ceil(units.length/2);
    for(let i=0;i<units.length*.2;i++){
      const space=[at-i,at+i].find(j=>units[j]?.trim()==='');
      if(space!=null){at=space;break;}
    }
    return [units.slice(0,at).join('').trim(),units.slice(at).join('').trim()].filter(Boolean);
  }

  function paint(ctx,cue,w,h){
    // Measure glyphs at one reference size, then uniformly scale both lines,
    // borders and padding. Ink bounds include overhangs and font fallback.
    ctx.font='700 100px "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", sans-serif';
    ctx.textAlign='left';
    ctx.textBaseline='alphabetic';
    const preferred=Math.min(w*.063,h*.29)/100;
    let lines=cue.text.split('\n').map(line=>line.trim());
    if(lines.length===1&&ctx.measureText(lines[0]).width*preferred>w*.86)lines=wrap(lines[0]);
    const metrics=lines.map(line=>ctx.measureText(line));
    const ascent=Math.max(75,...metrics.map(m=>m.actualBoundingBoxAscent));
    const descent=Math.max(20,...metrics.map(m=>m.actualBoundingBoxDescent));
    const lineHeight=ascent+descent+18;
    const boxWidth=Math.max(...metrics.map(m=>Math.max(m.width,m.actualBoundingBoxLeft+m.actualBoundingBoxRight)))+84;
    const boxHeight=lines.length*lineHeight+20;
    const scale=Math.min(preferred,w*.94/boxWidth,h*.92/boxHeight);
    ctx.translate(w/2,h/2);
    ctx.scale(scale,scale);
    if(cue.style==='box'){
      ctx.fillStyle='rgba(12,15,20,.76)';
      ctx.beginPath();
      ctx.roundRect(-boxWidth/2,-boxHeight/2,boxWidth,boxHeight,18);
      ctx.fill();
    }
    ctx.lineJoin='round';
    ctx.lineWidth=11;
    ctx.strokeStyle='rgba(8,10,14,.92)';
    ctx.fillStyle=cue.style==='gold'?'#ffda63':'#ffffff';
    lines.forEach((line,i)=>{
      const m=metrics[i];
      const x=(m.actualBoundingBoxLeft-m.actualBoundingBoxRight)/2;
      const y=(i-(lines.length-1)/2)*lineHeight+(ascent-descent)/2;
      if(cue.style!=='box')ctx.strokeText(line,x,y);
      ctx.fillText(line,x,y);
    });
  }

  const rendered=new WeakMap();
  function draw(canvas,caption,width,height){
    if(!Number.isFinite(width)||!Number.isFinite(height)||width<=0||height<=0)throw Error('字幕画面尺寸无效');
    const s=Math.min(1,1280/Math.max(width,height));
    const w=Math.max(1,Math.round(width*s)),h=Math.max(1,Math.round(height*s*.22));
    const last=rendered.get(canvas);
    if(last&&canvas.width===w&&canvas.height===h&&last.text===caption?.text&&
       last.style===caption?.style&&last.position===caption?.position)return;
    Object.assign(canvas.style,{width:'100%',height:'22%',position:'absolute',left:'0',
      top:tops[caption?.position]||tops.bottom,pointerEvents:'none'});
    canvas.width=w;
    canvas.height=h;
    const ctx=canvas.getContext('2d',{alpha:true});
    if(!ctx)throw Error('浏览器无法绘制字幕');
    if(caption)paint(ctx,caption,w,h);
    rendered.set(canvas,{text:caption?.text,style:caption?.style,position:caption?.position});
  }
  function images(snapshot){
    const {captions=[],width,height}=snapshot;
    validate(captions);
    if(!captions.length)return [];
    const canvas=document.createElement('canvas');
    return captions.map(cue=>{
      draw(canvas,cue,width,height);
      const png=canvas.toDataURL('image/png');
      if(!png.startsWith('data:image/png;base64,'))throw Error('字幕 PNG 生成失败');
      return png;
    });
  }
  return {draw,images,decodeSrt,parseSrt,readSrt,toSrt,validate,frameAt};
})();
