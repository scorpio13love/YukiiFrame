// Shared silent clip and local model stand-ins for the two SVD batch workflows.
const {randomUUID}=require('node:crypto');
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');

// A small silent VP8 clip exercises playback without a model or fixture files.
async function sample(page){
  const bytes=await page.evaluate(async()=>{
    const canvas=document.createElement('canvas');
    canvas.width=160;canvas.height=90;
    const ctx=canvas.getContext('2d'),stream=canvas.captureStream(12);
    const recorder=new MediaRecorder(stream,{mimeType:'video/webm;codecs=vp8'});
    const result=new Promise((resolve,reject)=>{
      recorder.ondataavailable=e=>resolve(e.data);
      recorder.onerror=e=>reject(e.error);
    });
    recorder.start();
    for(const color of ['#39546e','#868ae5','#7fc3d1']){
      ctx.fillStyle=color;
      ctx.fillRect(0,0,canvas.width,canvas.height);
      await new Promise(resolve=>setTimeout(resolve,120));
    }
    recorder.stop();
    const blob=await result;
    stream.getTracks().forEach(track=>track.stop());
    return Array.from(new Uint8Array(await blob.arrayBuffer()));
  });
  return Buffer.from(bytes);
}

function complete(job){
  Object.assign(job,{status:'done',progress:1,video_url:'/outputs/'+job.id+'.mp4'});
}

async function queue(page,errors,endpoint,variants){
  const gpu={name:'Simulated device',total_mb:0,free_mb:0};
  const video=await sample(page);
  const state={groups:[],receipts:[],polls:[],cancelled:[],loseNext:false};
  await page.route('**/api/models**',route=>route.fulfill({json:{gpu,models:[
    {id:'still',name:'Test SD',kind:'SD',capability:'image',ready:true},
    {id:'motion',name:'Test SVD',kind:'SVD',capability:'video',ready:true}
  ]}}));
  await page.route('**/api/device**',route=>route.fulfill({json:{gpu,loaded:[]}}));
  await page.route('**/outputs/*.mp4',route=>route.fulfill({contentType:'video/webm',body:video}));
  await page.route('**/api/jobs**',route=>{
    const req=route.request(),method=req.method(),path=new URL(req.url()).pathname;
    if(method==='POST'&&path===endpoint){
      const payload=req.postDataJSON();
      const {submission_id,model_id,seed,steps,fps,image_fit}=payload;
      const jobs=Array.from({length:payload.count},(_,i)=>({
        id:randomUUID().replaceAll('-',''),submission_id,submission_index:i,model_id,model_name:'Test SVD',
        mode:'img2vid',width:1024,height:576,fps,steps,image_fit,seed,status:'queued',progress:0,video_url:null,
        ...variants(payload,i)
      }));
      state.groups.push({payload,jobs});
      if(state.loseNext){
        state.loseNext=false;
        jobs.forEach(complete);
        return route.abort('failed');
      }
      return route.fulfill({status:202,json:{jobs}});
    }
    if(method==='GET'&&path==='/api/jobs')return route.fulfill({json:{jobs:[]}});
    for(const {jobs,payload} of state.groups){
      const receipt='/api/jobs/submissions/'+payload.submission_id;
      if(method==='GET'&&path===receipt){
        state.receipts.push(payload.submission_id);
        return route.fulfill({json:{jobs:state.receipt?.(jobs)??jobs}});
      }
      if(method==='POST'&&path===receipt+'/cancel'){
        for(const job of jobs)if(['queued','running'].includes(job.status)){
          state.cancelled.push(job.id);
          job.status='cancelled';
          job.cancel_requested=true;
        }
        return route.fulfill({json:{jobs}});
      }
      const job=jobs.find(j=>path==='/api/jobs/'+j.id);
      if(method==='GET'&&job){
        state.polls.push(job.id);
        if(job.status==='queued')Object.assign(job,{status:'running',progress:.25});
        return route.fulfill({json:job});
      }
    }
    errors.push(method+' '+path);
    return route.fulfill({status:400,json:{error:'Unexpected request'}});
  });
  return state;
}

module.exports={png,complete,queue};
