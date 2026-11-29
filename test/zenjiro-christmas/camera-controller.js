(function () {
'use strict';
const CAMERA_TIMING=Object.freeze({request:30000,frame:8000,retryDelay:300,maxAttempts:2});
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const abortError=()=>Object.assign(new Error('Camera operation cancelled'),{name:'AbortError'});
function deadline(promise,ms,name,signal){
  let timer,cancel;
  const ended=new Promise((_,reject)=>{
    timer=setTimeout(()=>reject(Object.assign(new Error(name),{name})),ms);
    cancel=()=>reject(abortError());
    if(signal?.aborted)cancel();else signal?.addEventListener('abort',cancel,{once:true});
  });
  return Promise.race([promise,ended]).finally(()=>{clearTimeout(timer);signal?.removeEventListener('abort',cancel);});
}
const LOG_KEY='amephoto:zenjiro-christmas:camera:v1';
function createLog(storage){
  let entries=[];
  try{const previous=JSON.parse(storage?.getItem(LOG_KEY)||'[]');if(Array.isArray(previous))entries=previous.slice(-160);}catch{}
  return {record(event,detail={}){
    entries.push({time:new Date().toISOString(),event,...detail});if(entries.length>160)entries.shift();
    try{storage?.setItem(LOG_KEY,JSON.stringify(entries));}catch{}
  },read:()=>JSON.parse(JSON.stringify(entries))};
}
function bindLifecycle(camera,{document:doc,window:win,resume,suspend=()=>{}}){
  let suspended=false,resuming=false;
  function hide(force=false){
    if(suspended)return;
    // A permission prompt can briefly hide Safari. Do not cancel/duplicate that consent request.
    if(!force&&camera.inFlight&&camera.unsettled){camera.log.record('lifecycle.consent-pending');return;}
    suspended=true;suspend();camera.stop({preserveWanted:true});
    camera.log.record('lifecycle.suspended');
  }
  async function show(){
    if(doc.hidden||!suspended||!camera.wanted||resuming)return;
    resuming=true;
    try{
      if(camera.inFlight)await camera.inFlight.catch(()=>{});
      if(doc.hidden||!camera.wanted||camera.unsettled)return;
      suspended=false;camera.log.record('lifecycle.resume');await resume();
    }finally{resuming=false;}
  }
  doc.addEventListener('visibilitychange',()=>doc.hidden?hide():show());
  win.addEventListener('pagehide',()=>hide(true));
  win.addEventListener('pageshow',show);
  camera.onSettled=()=>doc.hidden?hide():show();
  return {hide,show};
}
class BrowserCamera {
  constructor({video, mediaDevices, log, timing = CAMERA_TIMING, changed = () => {}}) {
    Object.assign(this,{video,mediaDevices,log,timing,changed});
    this.epoch=0; this.ready=false; this.wanted=false; this.inFlight=null; this.unsettled=false;
    for(const event of ['loadedmetadata','loadeddata','canplay','playing','waiting','stalled','suspend','error']) {
      video.addEventListener(event, () => log.record('video.'+event, this.snapshot()));
    }
  }
  snapshot() {
    return {readyState:this.video.readyState, width:this.video.videoWidth, height:this.video.videoHeight,
      paused:this.video.paused, errorCode:this.video.error?.code || null, tracks:(this.stream?.getVideoTracks() || []).map(track => ({readyState:track.readyState,muted:track.muted,enabled:track.enabled}))};
  }
  hasFrame() {
    const track=this.stream?.getVideoTracks()[0];
    return this.ready && !!this.stream?.active && track?.readyState==='live' && track.enabled && !track.muted &&
      this.video.readyState>=2 && this.video.videoWidth>0 && this.video.videoHeight>0;
  }
  release() {
    const stream=this.stream;this.stream=null;this.ready=false;
    stream?.getTracks().forEach(track => track.stop());
    this.video.pause();this.video.srcObject=null;this.video.load();this.changed();
  }
  stop({preserveWanted=false}={}) {
    if(!preserveWanted)this.wanted=false;
    this.epoch++;this.abort?.abort();this.release();this.log.record('web.stop');
  }
  start() {
    this.wanted=true;
    if(this.hasFrame())return Promise.resolve();
    if(this.inFlight)return this.inFlight;
    if(this.unsettled)return Promise.reject(new Error('前のカメラ許可処理を完了してから再試行してください。'));
    const token=++this.epoch;
    this.abort=new AbortController();
    this.inFlight=this.run(token,this.abort.signal).finally(()=>{this.inFlight=null});return this.inFlight;
  }
  async run(token,signal) {
    if(!this.mediaDevices?.getUserMedia)throw new Error('HTTPSまたはlocalhostで確認してください。');
    for(let attempt=1;attempt<=this.timing.maxAttempts;attempt++) {
      this.log.record('web.attempt',{attempt});this.release();
      try {
        this.unsettled=true;
        const request=Promise.resolve().then(()=>this.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'}},audio:false}));
        const acquired=request.then(stream=>{
          this.unsettled=false;setTimeout(()=>this.onSettled?.(),0);
          if(token!==this.epoch){stream.getTracks().forEach(track=>track.stop());throw Object.assign(new Error('cancelled'),{name:'AbortError'});}
          return stream;
        },error=>{this.unsettled=false;setTimeout(()=>this.onSettled?.(),0);throw error});
        const stream=await deadline(acquired,this.timing.request,'GetUserMediaTimeout',signal);
        if(token!==this.epoch){stream.getTracks().forEach(track=>track.stop());throw abortError();}
        this.stream=stream;this.log.record('getUserMedia.success',this.snapshot());
        for(const track of stream.getVideoTracks())for(const event of ['mute','unmute','ended'])track.addEventListener(event,()=>{
          this.log.record('track.'+event,this.snapshot());
          if(this.stream===stream){
            if(event==='ended'){const wasReady=this.ready;this.ready=false;if(wasReady)this.onFailure?.(new Error('Camera track ended'));}
            this.changed();
          }
        });
        this.video.muted=true;this.video.autoplay=true;this.video.playsInline=true;
        this.video.srcObject=stream;
        let frameCallback, delivered=false, playState='pending';
        const initialTime=Number(this.video.currentTime)||0;
        if(this.video.requestVideoFrameCallback)frameCallback=this.video.requestVideoFrameCallback(()=>{delivered=true;});
        const began=Date.now();
        this.log.record('video.play.pending');
        // Attach rejection handler immediately; neither play() nor frame arrival may hang indefinitely.
        const play=Promise.resolve(this.video.play()).then(()=>{playState='fulfilled';this.log.record('video.play.success',this.snapshot());},error=>{
          playState='rejected';this.log.record('video.play.failure',{name:error.name,message:error.message,...this.snapshot()});throw error;
        });
        try {
          await deadline(play,this.timing.frame,'VideoPlayTimeout',signal);
          while(token===this.epoch && Date.now()-began<this.timing.frame) {
            const track=stream.getVideoTracks()[0];
            if(track?.readyState==='ended')throw Object.assign(new Error('Video track ended'),{name:'TrackEndedError'});
            if(this.video.readyState>=2 && this.video.videoWidth>0 && this.video.videoHeight>0 && track?.enabled && !track.muted &&
              (!this.video.requestVideoFrameCallback || delivered || this.video.currentTime>initialTime+.01)) {
              this.ready=true;this.changed();this.log.record('web.first-frame',{evidence:delivered?'frame-callback':this.video.currentTime>initialTime+.01?'media-clock':'metadata',...this.snapshot()});return;
            }
            await sleep(40);
          }
          throw Object.assign(new Error('カメラ映像が届きませんでした。'),{name:'CameraFrameTimeout'});
        } finally {
          if(frameCallback!==undefined)this.video.cancelVideoFrameCallback?.(frameCallback);
          this.log.record('web.frame-wait.end',{playState,...this.snapshot()});
        }
      } catch(error) {
        this.log.record('web.attempt.failure',{attempt,name:error.name,message:error.message,...this.snapshot()});
        this.release();
        const denied=['NotAllowedError','SecurityError','NotFoundError'].includes(error.name);
        if(denied)this.wanted=false;
        const terminal=denied || error.name==='GetUserMediaTimeout';
        if(token!==this.epoch || terminal || attempt===this.timing.maxAttempts) {
          this.epoch++;throw error;
        }
        await sleep(this.timing.retryDelay);
        if(token!==this.epoch)throw Object.assign(new Error('cancelled'),{name:'AbortError'});
      }
    }
  }
}

window.AmeWebCamera={BrowserCamera,createLog,bindLifecycle,CAMERA_TIMING};
window.createChristmasWebCamera=function({finder,stage,changed}){
  let storage;try{storage=window.localStorage;}catch{}
  const log=createLog(storage);
  log.record('environment',{standalone:navigator.standalone===true||matchMedia('(display-mode: standalone)').matches,visibility:document.visibilityState});
  const camera=new BrowserCamera({video:finder,mediaDevices:navigator.mediaDevices,log,changed});
  const start=camera.start.bind(camera);
  camera.start=()=>{
    const rect=finder.getBoundingClientRect();
    log.record('finder.layout',{width:rect.width,height:rect.height,top:rect.top,left:rect.left,
      visibleHeight:Math.max(0,Math.min(rect.bottom,innerHeight)-Math.max(0,rect.top)),
      display:getComputedStyle(finder).display,canvasVisible:!stage.querySelector('canvas').hidden});
    return start();
  };
  if(new URLSearchParams(location.search).get('camera-debug')==='1'){
    const details=document.createElement('details');details.id='camera-diagnostics';details.open=true;
    const summary=document.createElement('summary');summary.textContent='カメラ診断（端末内のみ）';
    const output=document.createElement('pre');output.style.cssText='white-space:pre-wrap;overflow-wrap:anywhere;max-height:45vh;overflow:auto;user-select:text';
    details.append(summary,output);document.body.append(details);
    const update=()=>{if(details.open)output.textContent=JSON.stringify(log.read(),null,2)};
    details.addEventListener('toggle',update);setInterval(update,1000);update();
  }
  return camera;
};
})();
