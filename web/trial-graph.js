import {addNode,applyVideoModel,connect,createDocument,group} from './graph.js';

const coast='Wide coastal landscape, a white lighthouse with a red lantern room on the left third, snow-covered black rocks, a narrow inlet curving toward the horizon';
export const trialDefaults=Object.freeze({
  prompt:coast+', soft winter sunrise, pale apricot sky reflected in still water, fine grain, cinematic landscape photography',
  variation:coast+', same framing at blue hour, deep cobalt sky, an amber beacon and its long reflection on the water, fine grain, cinematic landscape photography',
  seed:1829
});

function promptText(value,label){
  const text=typeof value==='string'?value.trim():'';
  if(!text||Array.from(text).length>2000)throw Error(label+'需要 1 到 2000 个字符');
  return text;
}

// Keep just the local binding and an optional portable display hint. The
// catalogue also carries paths, diagnostics and component inventories.
function binding(model,capability){
  const video=capability==='video',label=video?'视频':'图片';
  const family=String(model?.kind??model?.family??'').toUpperCase();
  const supported=video?['SVD','H3-VIDEO']:['SD','SDXL','LCM','P-H3'];
  if(model?.ready!==true||model.capability!==capability||
    (family&&!supported.includes(family))||typeof model.id!=='string'||!/^[a-zA-Z0-9_-]{1,128}$/.test(model.id))
    throw Error('请选择本机可用的'+label+'模型');
  const fields={model:model.id,steps:video?25:family==='LCM'?7:family==='P-H3'?8:20};
  if(family==='H3-VIDEO'){
    fields.video=true;
    applyVideoModel(fields,{kind:'H3-Video',turbo_available:model.turbo_available});
  }
  if(typeof model.name==='string'&&model.name.trim()&&!/[\\/:{}\u0000-\u001f]/.test(model.name))
    fields.modelName=model.name.trim().slice(0,255);
  return fields;
}

export function trialGraph(options){
  const {mode,image,video,seed=trialDefaults.seed,prompt=trialDefaults.prompt,
    variation=trialDefaults.variation}=options??{};
  if(!['text','remix','film'].includes(mode))throw Error('请选择试跑模式');
  if(!Number.isInteger(seed)||seed<0||seed>2147483647)throw Error('随机种子需要 0 到 2147483647 之间的整数');
  const still={...binding(image,'image'),size:'768x512',strength:.55};
  const document=createDocument(true),steps=[];
  let previous;
  function stage(label,x,settings,text){
    const ids=new Set();
    // Leave space above the second prompt for the preceding live image edge.
    const input=text&&addNode(document,'text',x-340,previous?270:60,{prompt:text});
    const gen=addNode(document,'gen',x,0,{...settings,seed:(seed+steps.length)%2147483648});
    const result=addNode(document,'result',x+376,12);
    if(input){
      connect(document,input,gen);
      ids.add(input.id);
    }
    if(previous)connect(document,previous,gen);
    connect(document,gen,result);
    steps.push(gen.id);
    group(document,ids.add(gen.id).add(result.id),'0'+steps.length+' · '+label);
    previous=result;
  }
  stage('文生图',340,still,promptText(prompt,'文生图提示词'));
  if(mode!=='text')stage('图生图',1480,still,promptText(variation,'图生图提示词'));
  if(mode==='film')stage('图生视频',2260,{...binding(video,'video'),video:true});
  const title='本机试跑 · '+({text:'文生图',remix:'图生图',film:'图生视频'})[mode];
  return {title,document,targets:[...steps],steps};
}
