'use strict';
const settings=document.currentScript.dataset;
const pageAssets=settings.assets?new URL(settings.assets,document.baseURI):null;
const apiBase=settings.api||'';
const forestUrl=pageAssets?new URL('forest.jpg',pageAssets).href:'/forest.jpg';
async function initialRigs(){
 if(!pageAssets)return (await fetch('/rigs.json')).json();
 const response=await fetch(new URL('editor.html',pageAssets));
 if(!response.ok)throw Error('Could not load the demo performers.');
 const doc=new DOMParser().parseFromString(await response.text(),'text/html');
 return JSON.parse(doc.getElementById('rigs').textContent);
}
const $=id=>document.getElementById(id), canvas=$('stage'), ctx=canvas.getContext('2d'), note=s=>$('note').textContent=s, msg=s=>$('msg').textContent=s;
let assets=[],cast=[],bg=null,selected=0,tab='character',playing=true,clock=0,last=0,recording=false,replaying=false,take=[],start=0,replayTime=0,video=null,drag=null,busy=false;
let importedCues=[];
const liveCueNames=['Dance','Wave','Bow','Bounce','Still'];
const timelineMax=3600;
const timeline={length:12,cues:[]};
let timelineTime=0,timelineActive=false,editingTimelineCue=null;
const drafts={character:{},background:{}};
async function image(src){const i=new Image();i.src=src;await i.decode();return i}
async function loadRig(r){
 if(!r.name||!r.parts?.length||!r.frames?.length||![r.width,r.height,r.fps].every(x=>x>0&&isFinite(x)))throw Error('Invalid rig dimensions or animation.');
 const map=new Map(r.parts.map(p=>[p.id,p]));if(map.size!==r.parts.length)throw Error('Duplicate joint ID');
 for(const p of r.parts){let seen=new Set(),q=p;while(q){if(seen.has(q.id)||q.parent&&!map.has(q.parent))throw Error('Invalid rig hierarchy');seen.add(q.id);q=map.get(q.parent)}if(!p.image.startsWith('data:image/'))throw Error('Embed every piece in the rig')}
 return {r,map,imgs:await Promise.all(r.parts.map(p=>image(p.image)))}
}
function refresh(){const s=$('actor');s.replaceChildren();cast.forEach((a,i)=>s.add(new Option(performerName(i),i)));s.value=selected;$('scale').value=cast[selected]?.size||1;$('replay').disabled=!take.length;syncScript();for(const id of ['editCast','saveCharacter','exportCharacter'])$(id).disabled=!cast[selected];renderTimeline()}
function add(asset){cast.push({asset,x:cast.length?Math.min(800,240+cast.length*160):480,y:505,size:.9,cue:'Dance',since:clock});selected=cast.length-1;refresh()}
function invalidate(){if(recording||replaying)stopTake();take=[];refresh()}
const actorFrames=new WeakMap();
const frameInset=8;

function fitActorToStage(bounds,x,y,scale){
 const stageWidth=canvas.width-frameInset*2,stageHeight=canvas.height-frameInset*2;
 const fittedScale=Math.min(scale,stageWidth/(bounds.right-bounds.left),stageHeight/(bounds.bottom-bounds.top));
 const clamp=(value,min,max)=>Math.max(min,Math.min(max,value));
 return {
  x:clamp(x,frameInset-bounds.left*fittedScale,canvas.width-frameInset-bounds.right*fittedScale),
  y:clamp(y,frameInset-bounds.top*fittedScale,canvas.height-frameInset-bounds.bottom*fittedScale),
  scale:fittedScale
 };
}

function renderActor(a,cueState=a,at=clock){
 const {r,map,imgs}=assets[a.asset],t=(at-cueState.since)/1000;
 const animation=cueState.cue==='Dance'?r:cueState.cue==='Imported'?importedCues[cueState.importedCue]:null;
 const script=cueState.cue==='Script'&&a.motion?sampleMotion(a.motion,t):null;
 const f=script||(animation?animation.frames[Math.floor(Math.max(t,0)*animation.fps)%animation.frames.length]:{}),poses=new Map(),wave=Math.sin(t*5);
 const factor=a.size*400/r.height;
 const travelX=(script?.x||0)*factor*r.height,travelY=(script?.y||0)*factor*r.height;
 function pose(p){if(poses.has(p.id))return poses.get(p.id);let [x,y]=p.pivot,[dx,dy]=f.offsets?.[p.id]||[0,0];x+=dx;y+=dy;let angle=f.angles?.[p.id]||0;
 if(cueState.cue==='Wave'&&/^(left_arm|left_arm_hand)$/.test(p.id))angle=-85+wave*22;
 if(cueState.cue==='Wave'&&/^(LArm|left_upper_forelimb|left_upper_arm)$/i.test(p.id))angle=-85;
 if(cueState.cue==='Wave'&&/^(LForearm|left_forearm|left_forearm_hand)$/i.test(p.id))angle=-40+wave*26;
 if(cueState.cue==='Bow'&&/torso|head/i.test(p.id))angle=(1-Math.cos(t*3))*9;
 if(cueState.cue==='Bounce'&&!p.parent)y-=Math.abs(wave)*r.height*.09;
 let rot=angle*Math.PI/180;if(p.parent){let parent=map.get(p.parent),k=pose(parent),u=x-parent.pivot[0],v=y-parent.pivot[1];x=k.x+u*Math.cos(k.rot)-v*Math.sin(k.rot);y=k.y+u*Math.sin(k.rot)+v*Math.cos(k.rot);rot+=k.rot}
 let k={x,y,rot};poses.set(p.id,k);return k}
 // Bound every rotated sprite in the current pose, including limbs beyond the rest silhouette.
 const bounds={left:Infinity,top:Infinity,right:-Infinity,bottom:-Infinity};
 const pieces=r.parts.map((part,index)=>{
  const joint=pose(part),sprite=imgs[index];
  const x=joint.x-r.width/2,y=joint.y-r.height;
  const offsetX=part.origin[0]-part.pivot[0],offsetY=part.origin[1]-part.pivot[1];
  const halfWidth=sprite.width/2,halfHeight=sprite.height/2;
  const cos=Math.cos(joint.rot),sin=Math.sin(joint.rot);
  const centerX=x+(offsetX+halfWidth)*cos-(offsetY+halfHeight)*sin;
  const centerY=y+(offsetX+halfWidth)*sin+(offsetY+halfHeight)*cos;
  const extentX=Math.abs(cos)*halfWidth+Math.abs(sin)*halfHeight;
  const extentY=Math.abs(sin)*halfWidth+Math.abs(cos)*halfHeight;
  bounds.left=Math.min(bounds.left,centerX-extentX);
  bounds.right=Math.max(bounds.right,centerX+extentX);
  bounds.top=Math.min(bounds.top,centerY-extentY);
  bounds.bottom=Math.max(bounds.bottom,centerY+extentY);
  return {x,y,rotation:joint.rot,sprite,offsetX,offsetY};
 });
 const fit=fitActorToStage(bounds,a.x+travelX,a.y+travelY,factor);
 actorFrames.set(a,{
  x:fit.x-travelX,y:fit.y-travelY,
  left:fit.x+bounds.left*fit.scale,right:fit.x+bounds.right*fit.scale,
  top:fit.y+bounds.top*fit.scale,bottom:fit.y+bounds.bottom*fit.scale
 });
 ctx.save();
 ctx.translate(fit.x,fit.y);
 ctx.scale(fit.scale,fit.scale);
 for(const piece of pieces){
  ctx.save();
  ctx.translate(piece.x,piece.y);
  ctx.rotate(piece.rotation);
  ctx.drawImage(piece.sprite,piece.offsetX,piece.offsetY);
  ctx.restore();
 }
 ctx.restore();
}
function paint(){ctx.fillStyle='#29382e';ctx.fillRect(0,0,960,576);if(bg){let s=Math.max(960/bg.img.width,576/bg.img.height);ctx.drawImage(bg.img,(960-bg.img.width*s)/2,(576-bg.img.height*s)/2,bg.img.width*s,bg.img.height*s)}
 cast.forEach((actor,index)=>{
  if(timelineActive)renderActor(actor,timelineCueState(index),timelineTime*1000);
  else renderActor(actor);
 });
}
function tick(now){let dt=last?Math.min(100,now-last):0;last=now;
 const advancingTimeline=playing&&timelineActive;
 if(advancingTimeline){timelineTime=Math.min(timeline.length,timelineTime+dt/1000);updateTimelinePosition()}
 else if(playing)clock+=dt;
 const timelineEnded=advancingTimeline&&timelineTime>=timeline.length;
 if(recording&&(timelineEnded||!take.length||now-start-take.at(-1).t>=50)){
  const frameCast=timelineActive?cast.map((actor,index)=>({...actor,...timelineCueState(index)})):cast;
  take.push({t:now-start,clock:timelineActive?timelineTime*1000:clock,cast:structuredClone(frameCast)});
 }
 if(timelineEnded){
  playing=false;syncTransport();
  if(recording){stopTake();note('Timeline take ready for replay.')}
  if(video?.state==='recording')video.stop();
 }
 if(replaying){replayTime+=dt;let i=take.findLastIndex(k=>k.t<=replayTime);if(i>=0){clock=take[i].clock;cast=structuredClone(take[i].cast)}if(replayTime>=take.at(-1).t){stopTake();if(video?.state==='recording')video.stop()}}
 paint();requestAnimationFrame(tick)}
function stopTake(){recording=false;replaying=false;$('record').textContent='Record take';$('mode').textContent='Rehearsal';refresh()}
function replay(){if(!take.length)return;timelineActive=false;replaying=true;playing=false;replayTime=0;$('mode').textContent='Playing take';syncTransport()}
$('record').onclick=()=>{if(recording){stopTake();note('Take ready for replay.');return}take=[];recording=true;replaying=false;playing=true;start=performance.now();rewindFinishedTimeline();syncTransport();$('record').textContent='Finish take';$('mode').textContent='Recording'};
$('replay').onclick=replay;$('play').onclick=()=>{if(replaying)stopTake();playing=!playing;if(playing)rewindFinishedTimeline();syncTransport()};
$('stop').onclick=()=>{
 const opening=take[0];
 playing=false;
 replayTime=0;
 if(video?.state==='recording')video.stop();
 if(timelineActive){
  timelineTime=0;stopTake();updateTimelinePosition();syncTransport();paint();
  return;
 }
 if(opening){
  clock=opening.clock;
  cast=structuredClone(opening.cast);
 }else{
  clock=0;
  for(const actor of cast)actor.since=0;
 }
 selected=Math.min(selected,Math.max(0,cast.length-1));
 stopTake();
 syncTransport();
 paint();
};
const cueStatus=text=>$('cueStatus').textContent=text;
function addCueButton(container,label,activate){
 const button=document.createElement('button');
 button.type='button';button.className='cue';button.textContent=label;
 button.onclick=activate;container.append(button);
}
for(const cue of liveCueNames){
 addCueButton($('cues'),cue,()=>{
  if(!cast[selected]||replaying)return;
  leaveTimeline();
  Object.assign(cast[selected],{cue,since:clock});
  note(cue+' cued');logLocal(cue);
 });
}
function validateCue(clip){
 if(!clip||typeof clip.name!=='string'||!clip.name.trim()||!Number.isFinite(clip.fps)||clip.fps<=0||
   !Array.isArray(clip.joints)||!clip.joints.length||!Array.isArray(clip.frames)||!clip.frames.length)throw Error('Missing animation name, timing, joints, or frames.');
 const ids=new Set(clip.joints);
 if(ids.size!==clip.joints.length||clip.joints.some(id=>typeof id!=='string'||!id))throw Error('Invalid animation joint IDs.');
 const isObject=value=>value&&typeof value==='object'&&!Array.isArray(value);
 for(const frame of clip.frames){
  if(!isObject(frame))throw Error('Invalid animation frame.');
  if(frame.angles!=null&&(!isObject(frame.angles)||Object.entries(frame.angles).some(([id,angle])=>!ids.has(id)||!Number.isFinite(angle))))throw Error('Invalid animation joint angle.');
  if(frame.offsets!=null&&(!isObject(frame.offsets)||Object.entries(frame.offsets).some(([id,pair])=>!ids.has(id)||!Array.isArray(pair)||pair.length!==2||!pair.every(Number.isFinite))))throw Error('Invalid animation joint offset.');
 }
 return clip;
}
function renderImportedCues(){
 const container=$('importedCues');
 container.replaceChildren();
 importedCues.forEach((clip,index)=>addCueButton(container,clip.name,()=>{
  if(replaying)return;
  const actor=cast[selected];
  if(!actor){cueStatus('Select a performer to play this cue.');return}
  if(!cueFitsRig(clip,assets[actor.asset].r)){
   cueStatus('Select a performer with matching joints to play '+clip.name+'.');return;
  }
  leaveTimeline();
  Object.assign(actor,{cue:'Imported',importedCue:index,since:clock});
  playing=true;$('play').textContent='Pause';
  cueStatus('Playing '+clip.name+'.');logLocal(clip.name);
 }));
}
function addImportedCue(clip){
 importedCues.push(clip);
 renderImportedCues();
 renderTimelineCueOptions();
 cueStatus('Added '+clip.name+' to Live cues.');
}
function cueFitsRig(clip,rig){
 const joints=new Set(rig.parts.map(part=>part.id));
 return joints.size===clip.joints.length&&clip.joints.every(id=>joints.has(id));
}
function performerName(index){return assets[cast[index].asset].r.name+' · '+(index+1)}
function timelineCueLabel(cue){return cue.cue==='Imported'?importedCues[cue.importedCue].name:cue.cue==='Script'?'Movement script':cue.cue}
function timelineCueState(actor){
 const event=timeline.cues.findLast(cue=>cue.actor===actor&&cue.time<=timelineTime+1e-9);
 return event?{cue:event.cue,importedCue:event.importedCue,since:event.time*1000}:{cue:'Still',since:0};
}
function updateTimelinePosition(){
 const time=timelineTime.toFixed(2);
 if($('timelineTime').valueAsNumber!==Number(time))$('timelineTime').value=time;
 $('timelinePosition').value=time+' s';
 for(const cursor of $('timelineTracks').querySelectorAll('.timeline-cursor'))cursor.style.left=(timelineTime/timeline.length*100)+'%';
}
function syncTransport(){
 $('play').textContent=playing?'Pause':'Play';
 const timelinePlaying=playing&&timelineActive;
 $('timelinePlay').textContent=timelinePlaying?'Pause timeline':'Play timeline';
 $('timelinePlay').disabled=!timelinePlaying&&!timeline.cues.length;
}
function rewindFinishedTimeline(){
 if(timelineActive&&timelineTime>=timeline.length){timelineTime=0;updateTimelinePosition()}
}
function leaveTimeline(){timelineActive=false;syncTransport()}
function seekTimeline(time){
 if(recording||replaying)stopTake();
 playing=false;timelineActive=true;timelineTime=time;
 updateTimelinePosition();syncTransport();paint();
}
function renderTimelineCueOptions(preferred=$('timelineCue').value){
 const picker=$('timelineCue'),index=$('timelineActor').value;
 const actor=index===''?null:cast[Number(index)];
 picker.replaceChildren();
 if(actor){
  for(const cue of liveCueNames)picker.add(new Option(cue,cue));
  importedCues.forEach((clip,i)=>{
   if(cueFitsRig(clip,assets[actor.asset].r))picker.add(new Option(clip.name,'imported:'+i));
  });
  if(actor.motion)picker.add(new Option('Movement script','Script'));
  if(Array.from(picker.options).some(option=>option.value===preferred))picker.value=preferred;
 }
 picker.disabled=$('timelineAdd').disabled=!actor;
}
function renderTimeline(){
 const picker=$('timelineActor');
 const actor=editingTimelineCue?.actor??(picker.value===''?selected:Number(picker.value));
 picker.replaceChildren();
 cast.forEach((_,index)=>picker.add(new Option(performerName(index),index)));
 if(cast.length)picker.value=Math.min(actor,cast.length-1);
 renderTimelineCueOptions();
 $('timelineLength').value=timeline.length;
 $('timelineTime').max=timeline.length;
 $('timelineAt').max=timeline.length;
 $('timelineAdd').textContent=editingTimelineCue?'Update cue':'Add cue';
 $('timelineCancel').hidden=!editingTimelineCue;
 const ruler=$('timelineRuler'),tracks=$('timelineTracks'),list=$('timelineCues');
 ruler.replaceChildren();
 if(cast.length)for(const fraction of [0,.25,.5,.75,1]){
  const label=document.createElement('span');
  label.textContent=Number((timeline.length*fraction).toFixed(2))+' s';
  ruler.append(label);
 }
 tracks.replaceChildren(...cast.map((_,index)=>{
  const row=document.createElement('div'),label=document.createElement('span'),rail=document.createElement('div');
  row.className='timeline-track';label.className='timeline-track-label';rail.className='timeline-rail';
  label.textContent=label.title=performerName(index);
  for(const cue of timeline.cues.filter(event=>event.actor===index)){
   const marker=document.createElement('span');
   marker.className='timeline-mark';marker.style.left='clamp(8px, '+(cue.time/timeline.length*100)+'%, 100% - 8px)';
   rail.append(marker);
  }
  const cursor=document.createElement('span');cursor.className='timeline-cursor';rail.append(cursor);
  row.append(label,rail);
  return row;
 }));
 list.replaceChildren(...timeline.cues.map(cue=>{
  const item=document.createElement('li'),button=document.createElement('button'),remove=document.createElement('button');
  const label=cue.time.toFixed(2)+' s · '+performerName(cue.actor)+' · '+timelineCueLabel(cue);
  button.type='button';button.textContent=label;
  button.setAttribute('aria-pressed',String(editingTimelineCue===cue));
  button.onclick=()=>{
   editingTimelineCue=cue;
   seekTimeline(cue.time);
   $('timelineAt').value=cue.time;
   renderTimeline();
   renderTimelineCueOptions(cue.cue==='Imported'?'imported:'+cue.importedCue:cue.cue);
   $('timelineAt').focus();
  };
  remove.type='button';remove.className='timeline-delete';remove.textContent='Delete';
  remove.setAttribute('aria-label','Delete cue at '+label);
  remove.onclick=()=>deleteTimelineCue(cue);
  item.append(button,remove);return item;
 }));
 updateTimelinePosition();syncTransport();
}
const timelineStatus=text=>$('timelineStatus').textContent=text;
function clearTimelineEdit(){editingTimelineCue=null;renderTimeline()}
function deleteTimelineCue(cue){
 const index=timeline.cues.indexOf(cue);
 if(index===-1)return;
 timeline.cues.splice(index,1);
 if(editingTimelineCue===cue)editingTimelineCue=null;
 renderTimeline();
 timelineStatus('Deleted '+timelineCueLabel(cue)+' at '+cue.time.toFixed(2)+' s.');
 const buttons=$('timelineCues').querySelectorAll('.timeline-delete');
 (buttons[Math.min(index,buttons.length-1)]??$('timelineAdd')).focus();
}
$('timelineTime').oninput=()=>{
 const next=$('timelineTime').valueAsNumber;
 seekTimeline(next);
 if(!editingTimelineCue)$('timelineAt').value=next;
};
$('timelinePlay').onclick=()=>{
 if(!timeline.cues.length&&!(timelineActive&&playing))return;
 if(replaying)stopTake();
 playing=!(timelineActive&&playing);
 timelineActive=true;
 if(playing)rewindFinishedTimeline();
 syncTransport();
};
$('timelineLength').onchange=()=>{
 const length=$('timelineLength').valueAsNumber;
 if(!Number.isFinite(length)||length<1||length>timelineMax||length<(timeline.cues.at(-1)?.time??0)){
  $('timelineLength').value=timeline.length;
  timelineStatus('Choose a length from 1 to 3600 seconds that includes every cue.');
  return;
 }
 timeline.length=length;
 timelineTime=Math.min(timelineTime,length);
 if(!editingTimelineCue&&$('timelineAt').valueAsNumber>length)$('timelineAt').value=length;
 renderTimeline();timelineStatus('');
};
$('timelineActor').onchange=()=>renderTimelineCueOptions();
$('timelineForm').onsubmit=event=>{
 event.preventDefault();
 const time=$('timelineAt').valueAsNumber,actor=Number($('timelineActor').value),value=$('timelineCue').value;
 if(!Number.isFinite(time)||time<0||time>timeline.length||!cast[actor]||!value)return;
 const cue={time,actor,cue:value};
 if(value.startsWith('imported:')){cue.cue='Imported';cue.importedCue=Number(value.slice(9))}
 timeline.cues=timeline.cues.filter(item=>item!==editingTimelineCue&&(item.actor!==actor||item.time!==time));
 timeline.cues.push(cue);
 timeline.cues.sort((a,b)=>a.time-b.time||a.actor-b.actor);
 const verb=editingTimelineCue?'Updated':'Added';
 clearTimelineEdit();timelineStatus(verb+' '+timelineCueLabel(cue)+' at '+time.toFixed(2)+' s.');
};
$('timelineCancel').onclick=()=>{clearTimelineEdit();timelineStatus('')};
function readTimeline(value,scene,clips){
 if(value===undefined)return {length:12,cues:[]};
 if(!value||!Number.isFinite(value.length)||value.length<1||value.length>timelineMax||!Array.isArray(value.cues))throw Error('Invalid performance timeline.');
 const seen=new Set();
 for(const event of value.cues){
  if(!Number.isInteger(event?.actor)||!scene.cast[event.actor]||!Number.isFinite(event.time)||event.time<0||event.time>value.length)throw Error('Invalid timing or performer in the performance timeline.');
  const actor=scene.cast[event.actor],key=event.actor+':'+event.time;
  const valid=liveCueNames.includes(event.cue)||(event.cue==='Script'&&actor.motion?.length)||
   (event.cue==='Imported'&&Number.isInteger(event.importedCue)&&clips[event.importedCue]&&cueFitsRig(clips[event.importedCue],scene.assets[actor.asset]));
  if(!valid||seen.has(key))throw Error('Invalid or duplicate cue in the performance timeline.');
  seen.add(key);
 }
 return {length:value.length,cues:value.cues.slice().sort((a,b)=>a.time-b.time||a.actor-b.actor)};
}
$('cueFile').onchange=async event=>{
 const input=event.currentTarget,file=input.files[0],sceneCues=importedCues;
 if(!file)return;
 input.value='';
 try{
  const animation=JSON.parse(await file.text());
  const joints=animation?.format==='cutout-motion-1'?animation.joints:
   Array.isArray(animation?.parts)?animation.parts.map(part=>part?.id):null;
  if(!joints)throw Error('Choose a JSON file from Save movement or Export animated rig.');
  const name=file.name.replace(/(?:\.(?:motion|rig))?\.json$/i,'').trim()||'Imported animation';
  const clip=validateCue({name,fps:animation.fps,joints,frames:animation.frames});
  if(sceneCues!==importedCues)return;
  addImportedCue(clip);
 }catch(error){
  if(sceneCues===importedCues)cueStatus('Could not import animation. '+error.message);
 }
};
$('actor').onchange=()=>{selected=+$('actor').value;refresh()};$('add').onclick=()=>{invalidate();add(assets.length>1?(cast[selected]?.asset===0?1:0):0)};
$('remove').onclick=()=>{
 if(!cast[selected])return;
 invalidate();
 cast.splice(selected,1);
 timeline.cues=timeline.cues.filter(cue=>cue.actor!==selected).map(cue=>cue.actor>selected?{...cue,actor:cue.actor-1}:cue);
 editingTimelineCue=null;
 selected=Math.max(0,cast.length-1);refresh();
};
$('scale').oninput=()=>{if(cast[selected])cast[selected].size=+$('scale').value};
function point(e){
 const rect=canvas.getBoundingClientRect();
 return [(e.clientX-rect.left)*canvas.width/rect.width,(e.clientY-rect.top)*canvas.height/rect.height];
}
canvas.onpointerdown=e=>{
 if(replaying)return;
 const [x,y]=point(e);
 const index=cast.findLastIndex(actor=>{
  const frame=actorFrames.get(actor);
  return frame&&x>=frame.left&&x<=frame.right&&y>=frame.top&&y<=frame.bottom;
 });
 if(index<0)return;
 selected=index;
 refresh();
 const actor=cast[index],frame=actorFrames.get(actor);
 drag={actor,x:frame.x-x,y:frame.y-y};
 canvas.setPointerCapture(e.pointerId);
};
canvas.onpointermove=e=>{
 if(!drag)return;
 const [x,y]=point(e);
 drag.actor.x=x+drag.x;
 drag.actor.y=y+drag.y;
};
canvas.onpointerup=canvas.onpointercancel=()=>drag=null;
function download(blob,name){const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),20000)}
$('film').onclick=()=>{if(!window.MediaRecorder||!canvas.captureStream){note('Video export is unavailable in this browser. Save scene to keep your take.');return}if(video?.state==='recording'){video.stop();return}let stream=canvas.captureStream(30),chunks=[];video=new MediaRecorder(stream);video.ondataavailable=e=>chunks.push(e.data);video.onstop=()=>{download(new Blob(chunks,{type:video.mimeType}),video.mimeType.includes('mp4')?'Performance.mp4':'Performance.webm');stream.getTracks().forEach(t=>t.stop());$('film').textContent='Export video'};video.start();$('film').textContent='Finish video';if(take.length)replay();else {playing=true;rewindFinishedTimeline();syncTransport();note('Recording the stage. Choose Finish video to download.')}};
function fields(){return {brief:$('brief').value,feedback:$('feedback').value,style:$('style').value,anatomy:$('anatomy').value}}
function switchTab(v){drafts[tab]=fields();tab=v;let c=v==='character',d=drafts[v];$('cast').hidden=!c;$('sets').hidden=c;$('bodyType').hidden=!c;$('charTab').classList.toggle('active',c);$('bgTab').classList.toggle('active',!c);$('brief').value=d.brief||'';$('feedback').value=d.feedback||'';$('style').value=d.style||'Storybook gouache';$('anatomy').value=d.anatomy||'Upright human or animal';$('brief').placeholder=c?'A cinnamon bear in a velvet waistcoat':'A moonlit ballroom with a clear dance floor';$('designTitle').textContent=c?'Character workshop':'Background workshop';$('generate').textContent=c?'Create & rig character':'Create background';msg('')}
$('charTab').onclick=()=>switchTab('character');$('bgTab').onclick=()=>switchTab('background');
function readFile(f){return new Promise((resolve,reject)=>{const r=new FileReader;r.onload=()=>resolve(r.result);r.onerror=reject;r.readAsDataURL(f)})}
const characterReferences=[];
const maxCharacterReferences=4;
let readingReferences=false;
const referenceStatus=text=>$('referenceStatus').textContent=text;
function renderCharacterReferences(){
 const container=$('referencePreviews');
 container.replaceChildren();
 characterReferences.forEach((reference,index)=>{
  const item=document.createElement('li');
  const preview=new Image();
  preview.src=reference.src;
  preview.alt=reference.name;
  const remove=document.createElement('button');
  remove.type='button';remove.textContent='Remove';
  remove.setAttribute('aria-label','Remove '+reference.name);
  remove.onclick=()=>{
   characterReferences.splice(index,1);
   renderCharacterReferences();
   referenceStatus(characterReferences.length?characterReferences.length+' attached.':'');
   $('referenceFile').focus();
  };
  item.append(preview,remove);
  container.append(item);
 });
}
$('referenceFile').onchange=async event=>{
 const input=event.currentTarget,files=Array.from(input.files);
 if(!files.length)return;
 input.value='';
 if(readingReferences)return;
 if(files.length+characterReferences.length>maxCharacterReferences){
  referenceStatus('Attach up to four reference images at a time.');return;
 }
 readingReferences=true;
 input.disabled=true;
 referenceStatus('Reading images…');
 try{
  for(const file of files){
   const url=URL.createObjectURL(file);
   try{
    const preview=await image(url);
    const scale=Math.min(1,1024/Math.max(preview.naturalWidth,preview.naturalHeight));
    const canvas=surface(Math.max(1,Math.round(preview.naturalWidth*scale)),Math.max(1,Math.round(preview.naturalHeight*scale)));
    const context=canvas.getContext('2d',{alpha:false});
    context.fillStyle='#fff';
    context.fillRect(0,0,canvas.width,canvas.height);
    context.drawImage(preview,0,0,canvas.width,canvas.height);
    characterReferences.push({name:file.name,src:canvas.toDataURL('image/jpeg',.88)});
   }catch{
    throw Error('Could not read '+file.name+'. Try a JPG, PNG, or WebP.');
   }finally{URL.revokeObjectURL(url)}
  }
  referenceStatus(characterReferences.length+' attached.');
 }catch(error){referenceStatus(error.message)}
 finally{readingReferences=false;input.disabled=false;renderCharacterReferences()}
};
$('bgFile').onchange=async e=>{try{let src=await readFile(e.target.files[0]),img=await image(src);invalidate();bg={src,img,brief:'Imported backdrop'};msg('Backdrop placed.')}catch{msg('Could not read this image.')}};
$('rigFile').onchange=async e=>{
 const input=e.currentTarget,file=input.files[0],status=$('rigImportStatus');
 if(!file)return;
 input.value='';
 status.textContent='Importing rig…';
 try{
  const loaded=await loadRig(JSON.parse(await file.text()));
  invalidate();
  assets.push(loaded);
  add(assets.length-1);
  status.textContent='Added '+loaded.r.name+' to the stage.';
 }catch(err){
  status.textContent='Could not import the rig. '+err.message;
 }
};
$('save').onclick=()=>{
 drafts[tab]=fields();
 const scene={version:1,assets:assets.map(asset=>asset.r),cast,background:bg?.src,bgBrief:bg?.brief,take,clock,drafts,importedCues,timeline};
 download(new Blob([JSON.stringify(scene)],{type:'application/json'}),'Cutout-Scene.json');
};
$('open').onchange=async event=>{
 const input=event.currentTarget,file=input.files[0];
 if(!file)return;
 input.value='';
 try{
  const scene=JSON.parse(await file.text());
  if(scene.version!==1||!Array.isArray(scene.assets)||!Array.isArray(scene.cast))throw Error('Invalid scene.');
  const clips=scene.importedCues===undefined?[]:scene.importedCues;
  if(!Array.isArray(clips))throw Error('Invalid scene animations.');
  clips.forEach(validateCue);
  const validCast=actors=>Array.isArray(actors)&&actors.every(actor=>
   scene.assets[actor?.asset]&&(actor.cue!=='Imported'||(Number.isInteger(actor.importedCue)&&clips[actor.importedCue])));
  const recorded=scene.take??[];
  if(!validCast(scene.cast)||!Array.isArray(recorded)||recorded.some(frame=>!validCast(frame?.cast)))throw Error('Invalid scene cast or take.');
  const nextTimeline=readTimeline(scene.timeline,scene,clips);
  const loaded=await Promise.all(scene.assets.map(loadRig));
  const src=scene.background==='/forest.jpg'?forestUrl:scene.background;
  const backdrop=src?{src,img:await image(src),brief:scene.bgBrief}:null;
  stopTake();
  assets=loaded;bg=backdrop;cast=scene.cast;take=recorded;clock=scene.clock||0;selected=0;
  importedCues=clips;
  Object.assign(timeline,nextTimeline);
  timelineActive=false;timelineTime=0;editingTimelineCue=null;
  $('timelineActor').value='';$('timelineAt').value=0;timelineStatus('');
  renderImportedCues();cueStatus('');refresh();
  if(scene.drafts){
   switchTab(tab);
   Object.assign(drafts,scene.drafts);
   const draft=drafts[tab];
   $('brief').value=draft.brief||'';$('feedback').value=draft.feedback||'';
   $('style').value=draft.style||'Storybook gouache';$('anatomy').value=draft.anatomy||'Upright human or animal';
  }
  note('Scene opened.');
 }catch(error){note(error.message)}
};
function surface(w,h){let c=document.createElement('canvas');c.width=w;c.height=h;return c}
function quad(){
 const parts=[];function segment(id,parent,x,y,X,Y,r){let dx=X-x,dy=Y-y,minX=Math.floor(Math.min(x,X)-r),minY=Math.floor(Math.min(y,Y)-r),c=surface(Math.ceil(Math.abs(dx)+2*r+1),Math.ceil(Math.abs(dy)+2*r+1)),g=c.getContext('2d');g.lineWidth=r*2;g.lineCap='round';g.strokeStyle='#af9473';g.beginPath();g.moveTo(x-minX,y-minY);g.lineTo(X-minX,Y-minY);g.stroke();parts.push({id,parent,pivot:[x,y],origin:[minX,minY],image:c.toDataURL()})}
 for(const [name,x,offset] of [['farHind',128,-15],['farFront',270,-18],['nearHind',140,12],['nearFront',283,10]]){segment(name+'Upper','torso',x,190,x+offset,248,19);segment(name+'Lower',name+'Upper',x+offset,248,x+offset+4,310,11);segment(name+'Paw',name+'Lower',x+offset+4,310,x+offset+18,313,9)}
 segment('tail','torso',109,179,62,149,12);segment('torso',null,124,179,269,179,48);segment('head','torso',283,159,325,126,34);
 return {name:'Four-legged performer',width:410,height:348,fps:16,parts,frames:Array.from({length:40},(_,i)=>({angles:Object.fromEntries(parts.map(p=>[p.id,(p.id.includes('Upper')?15:p.id.includes('Lower')?-12:p.id==='tail'?16:0)*Math.sin(i*Math.PI/20+(/farFront|nearHind/.test(p.id)?Math.PI:0))]))}))}
}
function atlas(asset){let c=surface(1024,1024),g=c.getContext('2d'),cols=Math.ceil(Math.sqrt(asset.r.parts.length)),side=1024/cols;asset.imgs.forEach((im,i)=>{let s=(side-28)/Math.max(im.width,im.height);g.drawImage(im,(i%cols+.5)*side-im.width*s/2,(Math.floor(i/cols)+.5)*side-im.height*s/2,im.width*s,im.height*s)});return c.toDataURL()}
function split(sheet,base){let cols=Math.ceil(Math.sqrt(base.r.parts.length)),cw=sheet.width/cols,ch=sheet.height/cols;return base.r.parts.map((p,i)=>{let c=surface(Math.floor(cw),Math.floor(ch)),g=c.getContext('2d');g.drawImage(sheet,i%cols*cw,Math.floor(i/cols)*ch,cw,ch,0,0,c.width,c.height);let d=g.getImageData(0,0,c.width,c.height).data,l=c.width,r=-1,t=c.height,b=-1,n=0;
 for(let y=0;y<c.height;y++)for(let x=0;x<c.width;x++)if(d[(y*c.width+x)*4+3]>40){l=Math.min(l,x);r=Math.max(r,x);t=Math.min(t,y);b=Math.max(b,y);n++}
 if(n<25||n>c.width*c.height*.97)throw Error('The sheet needs clearer separation at '+p.id+'. Try generating again.');
 let target=surface(base.imgs[i].width,base.imgs[i].height);target.getContext('2d').drawImage(c,l,t,r-l+1,b-t+1,0,0,target.width,target.height);return {...p,image:target.toDataURL()}})}
let templates=[];
async function generate(revision){
 if(busy)return;
 const kind=tab,d=fields(),actor=cast[selected],target=actor?.asset,oldBg=bg,old=kind==='character'?assets[target]?.r?.brief:bg?.brief;
 if(kind==='character'&&readingReferences){msg('Wait for the reference images to finish loading.');return}
 const references=kind==='character'?characterReferences.map(reference=>reference.src):[];
 const entry=startLog((revision?'Revise ':'Create ')+kind,{request:d.brief,feedback:d.feedback,style:d.style,model:$('imageModel').value,referenceCount:references.length});
 if(!$('key').value.trim()){$('connection').open=true;$('key').focus();endLog(entry,'Missing API key',true);msg('Enter your own project key to generate artwork.');return}
 if(revision?!d.feedback.trim():!d.brief.trim()&&!references.length){endLog(entry,'Missing request or feedback',true);msg(revision?'Enter revision feedback.':'Describe what to create'+(kind==='character'?' or add a reference image.':'.'));return}
 if(revision&&((kind==='character'&&!actor)||(kind==='background'&&!bg))){endLog(entry,'No asset selected',true);msg('Select an existing asset to revise.');return}
 const key=$('key').value.trim(),model=$('imageModel').value;
 if(!model||$('imageModel').disabled){endLog(entry,'No image model selected',true);msg('Refresh models and choose an image model.');return}
 busy=true;$('generate').disabled=$('revise').disabled=true;msg('Creating artwork…');try{
 let base;
 if(kind==='character'){
  const human=d.anatomy==='Upright human'||(d.anatomy!=='Upright animal'&&/ballerina|human|woman|man\b|girl|boy|person|dancer|conductor/i.test(d.brief));
  base=revision?assets[target]:d.anatomy.startsWith('Four')?templates[2]:templates[human?1:0];
 }
 let art=kind==='character'?atlas(base):revision?oldBg.src:null;
 if(art&&!art.startsWith('data:')){let im=await image(art),c=surface(im.width,im.height);c.getContext('2d').drawImage(im,0,0);art=c.toDataURL()}
 const brief=[revision?old:'',d.brief,revision?d.feedback:''].filter(Boolean).join('. ');
 let res=await fetch(apiBase+'/api/image',{method:'POST',headers:{'Content-Type':'application/json','X-Studio-Key':key},body:JSON.stringify({kind,brief,style:d.style,guide:art,references,slots:base?.r.parts.map(p=>p.id),revision,model})});
 entry.httpStatus=res.status;let result=await res.json();entry.exchange=result.trace;if(!res.ok){if(res.status===401){$('connection').open=true;$('key').focus()}throw Error(result.error||'Generation failed')}
 entry.stage=kind==='character'?'Image decoding and rig assembly':'Backdrop decoding';let im=await image(result.image);if(kind==='background'){invalidate();bg={src:result.image,img:im,brief}}else{let r={...base.r,name:(d.brief||old||'Performer').slice(0,56),brief,parts:split(im,base)};let a=await loadRig(r);invalidate();assets.push(a);if(revision&&cast.includes(actor)){actor.asset=assets.length-1;refresh()}else add(assets.length-1)}
 endLog(entry,'Completed');msg(kind==='character'?'Character rigged and selected. Describe its performance in Movement script.':'Backdrop placed on stage.')
 }catch(err){endLog(entry,err.message,true);msg(err.message)}finally{busy=false;$('generate').disabled=$('revise').disabled=false}}
$('generate').onclick=()=>generate(false);$('revise').onclick=()=>generate(true);
(async()=>{const rigs=await initialRigs();templates=await Promise.all([...rigs,quad()].map(loadRig));assets=templates.slice(0,2);bg={src:forestUrl,img:await image(forestUrl),brief:'Painted alpine forest clearing'};add(0);requestAnimationFrame(tick)})().catch(e=>note(e.message));


function sampleMotion(keys,time){
 const index=keys.findIndex(k=>k.t>=time);
 if(index<0)return keys.at(-1);
 if(index===0)return keys[0];
 const a=keys[index-1],b=keys[index],ratio=(time-a.t)/(b.t-a.t);
 const mix=(x,y)=>x+(y-x)*ratio,angles={};
 let y=mix(a.y,b.y);
 if(b.arc==='rise')y=a.y+(b.y-a.y)*(1-(1-ratio)**2);
 if(b.arc==='fall')y=a.y+(b.y-a.y)*ratio**2;
 for(const id of new Set([...Object.keys(a.angles),...Object.keys(b.angles)]))angles[id]=mix(a.angles[id]||0,b.angles[id]||0);
 return {x:mix(a.x,b.x),y,angles}
}
function syncScript(){
 const a=cast[selected];$('scriptLabel').textContent=a?'Direct '+assets[a.asset].r.name:'Add a performer to script its movements';
 $('movement').value=a?.direction||'';$('scriptReplay').disabled=!a?.motion;$('scriptStatus').textContent=a?.motion?a.motion.length+' poses · '+a.motion.at(-1).t+' seconds':'';
}
function playScript(a){if(replaying)stopTake();a.cue='Script';a.since=clock;playing=true;leaveTimeline();renderTimelineCueOptions()}
$('movement').oninput=()=>{if(cast[selected])cast[selected].direction=$('movement').value};
$('scriptReplay').onclick=()=>{const a=cast[selected];if(a?.motion){playScript(a);logLocal('Replay movement script')}};
$('scriptCreate').onclick=async()=>{
 const a=cast[selected],instruction=$('movement').value.trim(),status=$('scriptStatus');
 const entry=startLog('Script movement',{instruction,performer:a?assets[a.asset].r.name:null});
 if(!a||!instruction){endLog(entry,'Missing performer or direction',true);status.textContent='Select a performer and describe the movement.';return}
 const jump=makeJumpMotion(instruction);
 if(jump){
  a.motion=jump;a.direction=instruction;
  playScript(a);syncScript();endLog(entry,'Playing local jump sequence');
  return
 }
 const key=$('key').value.trim();if(!key){endLog(entry,'Missing API key',true);$('connection').open=true;$('key').focus();status.textContent='Enter your project key, then choose Script & play.';return}
 const original=a.asset,r=assets[original].r;
 $('scriptCreate').disabled=true;status.textContent='Choreographing the performance…';
 try{const res=await fetch(apiBase+'/api/motion',{method:'POST',headers:{'Content-Type':'application/json','X-Studio-Key':key},body:JSON.stringify({instruction,joints:r.parts.map(p=>({id:p.id,parent:p.parent,pivot:p.pivot})),width:r.width,height:r.height})});
 entry.httpStatus=res.status;const data=await res.json();entry.exchange=data.trace;if(!res.ok)throw Error(data.error||'Movement generation failed.');
 if(!cast.includes(a)||a.asset!==original)throw Error('The performer changed. Run the request again.');
 a.motion=data.keys;a.direction=instruction;playScript(a);syncScript();endLog(entry,'Playing script');
 }catch(err){endLog(entry,err.message,true);status.textContent=err.message}finally{$('scriptCreate').disabled=false}
};

const logStorageKey='cutout-studio-activity-v2';
function restoreLog(){
 try{
  const saved=JSON.parse(sessionStorage.getItem(logStorageKey)||'[]');
  return Array.isArray(saved)?saved.slice(0,40).map(entry=>entry.status==='Pending'
   ? {...entry,status:'Interrupted',result:'The studio reloaded before this request finished.'}
   : entry):[];
 }catch{return []}
}
const requestHistory=restoreLog();
function saveLog(){
 try{sessionStorage.setItem(logStorageKey,JSON.stringify(requestHistory))}
 catch{/* The live log remains available when tab storage is disabled or full. */}
}
function logLocal(action){
 const performer=cast[selected];
 const entry=startLog(action,{performer:assets[performer.asset].r.name},false);
 endLog(entry,'Played locally · no model request');
}
function safeLog(value){
 const key=$('key').value.trim();
 return JSON.parse(JSON.stringify(value,(_,v)=>{
  if(typeof v!=='string')return v;
  if(key)v=v.split(key).join('[redacted]');
  return v.replace(/sk-[a-zA-Z0-9_*-]{4,}/g,'[redacted]').replace(/data:image[/][^;]+;base64,[a-zA-Z0-9+/=]+/gi,'[image omitted]');
 }))
}
function startLog(action,input,reveal=true){
 const entry={time:new Date().toISOString(),action,input:safeLog(input),status:'Pending'};
 requestHistory.unshift(entry);if(requestHistory.length>40)requestHistory.pop();
 if(reveal)$('logPanel').open=true;
 saveLog();renderLog();return entry
}
function endLog(entry,status,failed=false,reveal=true){
 entry.status=failed?'Failed':'Complete';entry.result=safeLog(status);if(entry.exchange)entry.exchange=safeLog(entry.exchange);
 saveLog();renderLog();if(failed&&reveal)$('logPanel').open=true
}
function renderLog(){
 const box=$('logEntries'),open=new Set([...box.querySelectorAll('details[open]')].map(n=>n.dataset.time));box.replaceChildren();$('logEmpty').hidden=!!requestHistory.length;$('logCount').textContent='· '+requestHistory.length;
 for(const entry of requestHistory){
  const row=document.createElement('details'),title=document.createElement('summary'),body=document.createElement('pre');
  row.dataset.time=entry.time;row.open=open.has(entry.time)||(entry===requestHistory[0]);
  title.textContent=new Date(entry.time).toLocaleTimeString()+' · '+entry.action+' · '+entry.status;
  body.textContent=JSON.stringify(entry,null,2);row.append(title,body);box.append(row)
 }
}
$('exportLog').onclick=()=>download(new Blob([JSON.stringify(safeLog(requestHistory),null,2)],{type:'application/json'}),'Cutout-Studio-Log.json');
$('clearLog').onclick=()=>{requestHistory.length=0;saveLog();renderLog()};

renderLog();

let lookupVersion=0;
const manualModels=['gpt-image-2.6-flare','gpt-image-2.6-sunburst'];
function setImageModels(models,preferred){
 const picker=$('imageModel');
 picker.replaceChildren(...models.map(model=>new Option(model,model)));
 picker.value=models.includes(preferred)?preferred:models.find(model=>model===manualModels[0])||models[0];
 picker.disabled=false;
}
function resetImageModels(){
 lookupVersion++;
 $('imageModel').replaceChildren(new Option('Load models with your API key',''));
 $('imageModel').disabled=true;
 $('loadModels').disabled=false;
 $('modelStatus').textContent='Lists models compatible with transparent puppet artwork and image editing.';
}
async function refreshImageModels(reveal=true){
 const key=$('key').value.trim(),picker=$('imageModel'),status=$('modelStatus'),previous=picker.value;
 if(!key){$('connection').open=true;$('key').focus();status.textContent='Enter your OpenAI project key first.';return}
 const version=++lookupVersion;
 const entry=startLog('Refresh image models',{},reveal);
 picker.disabled=true;$('loadModels').disabled=true;status.textContent='Checking available models…';
 try{
  const response=await fetch(apiBase+'/api/models',{method:'POST',headers:{'X-Studio-Key':key},cache:'no-store',signal:AbortSignal.timeout(15000)});
  entry.httpStatus=response.status;
  const data=await response.json();
  entry.exchange=data.trace;
  if(version!==lookupVersion){endLog(entry,'Superseded by a newer lookup');return}
  if(!response.ok)throw Error(data.error||'Model lookup failed.');
  if(!data.models.length)throw Error('OpenAI listed no compatible image models for this key.');
  setImageModels(data.models,previous);
  endLog(entry,'Loaded '+data.models.length+' compatible models');
  status.textContent='Choose an image model returned by OpenAI.';
 }catch(error){
  if(version!==lookupVersion){endLog(entry,'Superseded by a newer lookup');return}
  const reason=safeLog(error.message);
  setImageModels(manualModels,previous);
  status.textContent=reason+' You can choose a model manually. For restricted keys, enable Models read access to refresh the live list.';
  endLog(entry,reason,true,reveal);
 }finally{if(version===lookupVersion)$('loadModels').disabled=false}
}
$('loadModels').onclick=()=>refreshImageModels();
$('key').addEventListener('input',resetImageModels);
$('key').addEventListener('change',()=>{if($('key').value.trim())refreshImageModels()});

const rememberedKeyStorage='cutout-animatot.openai-project-key';
$('rememberKey').onclick=()=>{
 const key=$('key').value.trim();
 if(!key){$('keyStatus').textContent='Enter a project key first.';$('key').focus();return}
 try{
  localStorage.setItem(rememberedKeyStorage,key);
  $('keyStatus').textContent='Key saved in this browser.';
 }catch{$('keyStatus').textContent='This browser blocked saving. The key is still available in this tab.'}
};
$('clearKey').onclick=()=>{
 $('key').value='';
 resetImageModels();
 try{
  localStorage.removeItem(rememberedKeyStorage);
  $('keyStatus').textContent='Key cleared from this tab and this browser.';
 }catch{$('keyStatus').textContent='Key cleared from this tab. Browser storage was unavailable.'}
};
$('key').addEventListener('input',()=>{
 $('keyStatus').textContent='Select Remember key on this device to save this value.';
});
let rememberedKey;
try{rememberedKey=localStorage.getItem(rememberedKeyStorage)}catch{/* Tab-only entry remains available. */}
if(rememberedKey){
 $('key').value=rememberedKey;
 $('keyStatus').textContent='Using the key saved in this browser.';
 refreshImageModels(false);
}

function makeJumpMotion(instruction){
 const match=instruction.trim().match(/^jump(?: up)?(?:\s+(once|twice|three times|[1-9] times?))?[.!]?$/i);
 if(!match)return null;
 const count=({once:1,twice:2,'three times':3})[match[1]?.toLowerCase()]||parseInt(match[1],10)||1;
 const pose=(t,y,arc)=>({t,x:0,y,angles:{},arc});
 const poses=[pose(0,0)];
 for(let i=0;i<count;i++){
  poses.push(pose(i*.7+.12,0),pose(i*.7+.36,-.16,'rise'),pose(i*.7+.6,0,'fall'));
 }
 return poses
}

let rigEdit=null;
const rigDialog=$('rigDialog'),rigFrame=$('rigFrame');
$('editCast').onclick=()=>{
 if(replaying)stopTake();
 const actor=cast[selected];
 if(!actor)return;
 rigEdit={actor,asset:assets[actor.asset]};
 const url=new URL($('editCast').dataset.editor,location.href);
 url.searchParams.set('stage','1');
 url.searchParams.set('v','apply-stage-3');
 rigDialog.showModal();
 rigFrame.src=url.href;
};
$('closeRig').onclick=()=>rigDialog.close();
rigDialog.addEventListener('close',()=>{
 if(rigDialog.open)return;
 rigEdit=null;
 rigFrame.removeAttribute('src');
});
window.connectCutoutStageEditor=editorWindow=>{
 if(!rigEdit||!rigDialog.open||editorWindow!==rigFrame.contentWindow)throw Error('Close and reopen the editor to reconnect it to the stage.');
 const session=rigEdit,{actor,asset}=session;
 return {
  rig:structuredClone(asset.r),
  images:asset.imgs,
  apply:changes=>{
   if(session!==rigEdit||!rigDialog.open||!cast.includes(actor)||assets[actor.asset]!==asset)throw Error('The selected performer changed. Close and reopen the editor.');
   applyStageAnimation(actor,asset,structuredClone(changes));
  }
 };
};
function applyStageAnimation(actor,asset,{fps,frames,keyframes,pivots,addToLiveCues}){
  if(!Number.isFinite(fps)||fps<=0||!Array.isArray(frames)||!frames.length||
    !Array.isArray(pivots)||pivots.length!==asset.r.parts.length||
    pivots.some(pivot=>!Array.isArray(pivot)||pivot.length!==2||!pivot.every(Number.isFinite))){
   throw Error('The animation could not be applied. Close and reopen the editor, then try again.');
  }
  // The editor changes poses and pivots. The original artwork is already decoded onstage.
  const parts=asset.r.parts.map((part,index)=>({...part,pivot:pivots[index]}));
  const rig={...asset.r,parts,fps,frames,keyframes};
  let clip;
  if(addToLiveCues===true){
   const baseName=rig.name.trim()+' movement',names=new Set(importedCues.map(cue=>cue.name));
   let name=baseName;
   for(let suffix=2;names.has(name);suffix++)name=baseName+' '+suffix;
   clip=validateCue({name,fps:rig.fps,frames:rig.frames,joints:rig.parts.map(part=>part.id)});
  }
  assets.push({r:rig,map:new Map(parts.map(part=>[part.id,part])),imgs:asset.imgs});
  actor.asset=assets.length-1;
  actor.cue='Dance';
  actor.since=clock;
  invalidate();
  if(clip)addImportedCue(clip);
  playing=true;
  leaveTimeline();
  rigDialog.close();
  note('Playing the edited animation onstage for '+rig.name+'.');
}

const characterStatus=text=>$('characterStatus').textContent=text;
function openCharacterDB(){
 return new Promise((resolve,reject)=>{
  const request=indexedDB.open('cutout-character-library',1);
  request.onupgradeneeded=()=>request.result.createObjectStore('characters',{keyPath:'id'});
  request.onsuccess=()=>resolve(request.result);
  request.onerror=()=>reject(request.error);
 });
}
async function characterStore(mode,operation){
 const db=await openCharacterDB();
 try{
  return await new Promise((resolve,reject)=>{
   const transaction=db.transaction('characters',mode);
   const request=operation(transaction.objectStore('characters'));
   transaction.oncomplete=()=>resolve(request.result);
   transaction.onabort=()=>reject(transaction.error);
  })
 }finally{db.close()}
}
function selectSavedCharacter(){
 $('loadCharacter').disabled=!$('savedCharacters').value;
}
$('savedCharacters').onchange=selectSavedCharacter;
async function refreshCharacters(selectedId=''){
 const entries=await characterStore('readonly',store=>store.getAll());
 const picker=$('savedCharacters');
 picker.replaceChildren(new Option('Choose a saved character',''),...entries.sort((a,b)=>a.rig.name.localeCompare(b.rig.name)).map(entry=>new Option(entry.rig.name,entry.id)));
 picker.value=selectedId;
 selectSavedCharacter();
}
$('saveCharacter').onclick=async()=>{
 const actor=cast[selected];
 if(!actor)return;
 const rig=assets[actor.asset].r;
 const id=actor.libraryId||crypto.randomUUID();
 actor.libraryId=id;
 try{
  await characterStore('readwrite',store=>store.put({id,rig,direction:actor.direction,motion:actor.motion}));
  await refreshCharacters(id);
  characterStatus('Saved '+rig.name+' to this browser.');
 }catch(error){characterStatus('Could not save the character. '+error.message)}
};
$('loadCharacter').onclick=async()=>{
 try{
  const entry=await characterStore('readonly',store=>store.get($('savedCharacters').value));
  if(!entry)throw Error('Choose a saved character.');
  const loaded=await loadRig(entry.rig);
  invalidate();
  assets.push(loaded);
  add(assets.length-1);
  Object.assign(cast[selected],{libraryId:entry.id,direction:entry.direction,motion:entry.motion});
  syncScript();
  renderTimelineCueOptions();
  characterStatus('Added '+entry.rig.name+' to the stage.');
 }catch(error){characterStatus(error.message)}
};
$('exportCharacter').onclick=()=>{
 const actor=cast[selected];
 if(!actor)return;
 const rig=assets[actor.asset].r;
 download(new Blob([JSON.stringify(rig)],{type:'application/json'}),rig.name.replace(/[^a-z0-9]+/gi,'-')+'.rig.json');
};
refreshCharacters().catch(()=>characterStatus('Browser character storage is unavailable. Export and import rig files to keep characters.'));

const performancePanel=$('performance'), fullscreenButton=$('fullscreen');
function syncFullscreen(){
 const active=document.fullscreenElement===performancePanel||performancePanel.classList.contains('is-fullscreen');
 fullscreenButton.textContent=active?'Exit fullscreen':'Fullscreen';
 fullscreenButton.setAttribute('aria-pressed',String(active));
}
function exitFullscreenFallback(){
 performancePanel.classList.remove('is-fullscreen');
 document.body.classList.remove('watching-performance');
 syncFullscreen();
}
fullscreenButton.onclick=async()=>{
 if(document.fullscreenElement===performancePanel){await document.exitFullscreen();return}
 if(performancePanel.classList.contains('is-fullscreen')){exitFullscreenFallback();return}
 if(performancePanel.requestFullscreen){
  try{await performancePanel.requestFullscreen();syncFullscreen();return}catch{/* Use the in-page viewer when native fullscreen is unavailable. */}
 }
 performancePanel.classList.add('is-fullscreen');
 document.body.classList.add('watching-performance');
 syncFullscreen();
};
document.addEventListener('fullscreenchange',syncFullscreen);
document.addEventListener('keydown',event=>{if(event.key==='Escape'&&performancePanel.classList.contains('is-fullscreen'))exitFullscreenFallback()});

const partsImport=window.CutoutPartsImport;
const partsReview=$('partsReview');
let pendingParts=null;
let partsImportVersion=0;

function cropParts(source,regions){
 for(const part of regions){
  const crop=surface(part.w,part.h),context=crop.getContext('2d');
  const output=context.createImageData(part.w,part.h);
  for(const pixel of part.pixels){
   const x=pixel%source.width-part.x,y=Math.floor(pixel/source.width)-part.y;
   const from=pixel*4,to=(y*part.w+x)*4;
   for(let channel=0;channel<4;channel++)output.data[to+channel]=source.data[from+channel];
  }
  context.putImageData(output,0,0);
  part.preview=crop;
  part.image=crop.toDataURL('image/png');
  delete part.pixels;
 }
}

function drawPartsReview(rig){
 const preview=$('partsPreview'),ctx=preview.getContext('2d');
 ctx.clearRect(0,0,preview.width,preview.height);
 const {regions,assignment}=pendingParts;
 if(!rig)return;
 const scale=Math.min((preview.width-20)/rig.width,(preview.height-20)/rig.height);
 ctx.save();
 ctx.translate((preview.width-rig.width*scale)/2,(preview.height-rig.height*scale)/2);
 ctx.scale(scale,scale);
 const byId=new Map(rig.parts.map(part=>[part.id,part]));
 rig.parts.forEach(part=>{
  const piece=regions[assignment.indexOf(part.id)];
  ctx.drawImage(piece.preview,...part.origin);
 });
 ctx.lineWidth=1/scale;
 ctx.strokeStyle='#56d6df';
 ctx.fillStyle='#eafaff';
 for(const part of rig.parts){
  const parent=byId.get(part.parent);
  if(parent){ctx.beginPath();ctx.moveTo(...parent.pivot);ctx.lineTo(...part.pivot);ctx.stroke()}
  ctx.beginPath();ctx.arc(...part.pivot,3/scale,0,Math.PI*2);ctx.fill();ctx.stroke();
 }
 ctx.restore();
}

function drawPartsSource(){
 const {source,regions}=pendingParts;
 const preview=$('partsSource'),ctx=preview.getContext('2d'),scale=Math.min(preview.width/source.width,preview.height/source.height);
 const x=(preview.width-source.width*scale)/2,y=(preview.height-source.height*scale)/2;
 ctx.clearRect(0,0,preview.width,preview.height);
 ctx.drawImage(source,x,y,source.width*scale,source.height*scale);
 ctx.font='bold 12px system-ui';
 ctx.textAlign='center';ctx.textBaseline='middle';
 regions.forEach((part,i)=>{
  const l=x+part.x*scale,t=y+part.y*scale;
  ctx.strokeStyle='#56d6df';ctx.strokeRect(l,t,part.w*scale,part.h*scale);
  const cx=l+part.w*scale/2,cy=t+part.h*scale/2;
  ctx.fillStyle='#183638';ctx.beginPath();ctx.arc(cx,cy,10,0,Math.PI*2);ctx.fill();
  ctx.fillStyle='#fff';ctx.fillText(String(i+1),cx,cy);
 });
}

function updatePartsPreview(){
 const state=pendingParts;
 state.rig=null;
 try{state.rig=partsImport.build(state.name,state.regions,state.assignment)}
 catch(error){$('partsReviewStatus').textContent=error.message}
 if(state.rig){
  const unassigned=state.assignment.filter(role=>!role).length;
  $('partsReviewStatus').textContent=unassigned?unassigned+' unassigned '+(unassigned===1?'piece will':'pieces will')+' be left out.':'Check the proposed joints before adding the rig.';
 }
 $('confirmParts').disabled=!state.rig;
 drawPartsReview(state.rig);
}

function renderPartsRoles(){
 const {regions,assignment}=pendingParts,list=$('partsRoles');
 list.replaceChildren(...regions.map((region,index)=>{
  const row=document.createElement('li'),thumb=new Image(),label=document.createElement('label'),picker=document.createElement('select');
  thumb.src=region.image;thumb.alt='';
  label.textContent='Piece '+(index+1);
  label.htmlFor=picker.id='partRole'+index;
  picker.add(new Option('Unassigned',''));
  for(const role of partsImport.roles)picker.add(new Option(partsImport.label(role),role));
  picker.value=assignment[index];
  picker.onchange=()=>{assignment[index]=picker.value;updatePartsPreview()};
  row.append(thumb,label,picker);
  return row;
 }));
 updatePartsPreview();
}

$('partsFile').onchange=async event=>{
 const input=event.currentTarget,file=input.files[0],status=$('partsImportStatus');
 input.value='';
 if(!file)return;
 const version=++partsImportVersion;
 const url=URL.createObjectURL(file);
 status.textContent='Finding character parts…';
 try{
  const art=await image(url);
  if(version!==partsImportVersion)return;
  if(art.naturalWidth*art.naturalHeight>partsImport.maxPixels)throw Error('Choose an image with 8 million pixels or fewer.');
  const source=surface(art.naturalWidth,art.naturalHeight),ctx=source.getContext('2d',{willReadFrequently:true});
  ctx.drawImage(art,0,0);
  const pixels=ctx.getImageData(0,0,source.width,source.height);
  const hasAlpha=pixels.data.some((value,index)=>index%4===3&&value===0);
  const white=!hasAlpha&&partsImport.removeWhiteBackground(pixels);
  if(!hasAlpha&&!white)throw Error('Use a transparent PNG or a sheet with a solid white background.');
  const regions=partsImport.detect(pixels);
  const assignment=partsImport.suggest(regions);
  cropParts(pixels,regions);
  if(white)ctx.putImageData(pixels,0,0);
  pendingParts={name:file.name.replace(/\.[^.]+$/,'').trim()||'Imported character',source,regions,assignment};
  $('partsReviewCount').textContent=regions.length+' separated pieces found. '+(white?'White background removed. ':'')+'Left and right are the character’s.';
  drawPartsSource();
  renderPartsRoles();
  partsReview.showModal();
  status.textContent='';
 }catch(error){
  if(version===partsImportVersion)status.textContent='Could not import parts. '+error.message;
 }finally{URL.revokeObjectURL(url)}
};
$('swapPartsSides').onclick=()=>{
 pendingParts.assignment=pendingParts.assignment.map(role=>role.replace(/^(left|right)_/,(_,side)=>side==='left'?'right_':'left_'));
 renderPartsRoles();
};
$('cancelParts').onclick=()=>partsReview.close();
partsReview.addEventListener('close',()=>{if(!partsReview.open)pendingParts=null});
$('confirmParts').onclick=async()=>{
 const state=pendingParts,rig=state?.rig;
 if(!rig)return;
 $('confirmParts').disabled=true;
 try{
  const asset=await loadRig(rig);
  if(state!==pendingParts||rig!==state.rig||!partsReview.open)return;
  invalidate();
  assets.push(asset);add(assets.length-1);
  cast[selected].cue='Still';
  partsReview.close();
  $('partsImportStatus').textContent='Added '+asset.r.name+' to the stage. Use Edit selected rig to adjust joints.';
 }catch(error){
  if(state!==pendingParts)return;
  $('partsReviewStatus').textContent=error.message;
  $('confirmParts').disabled=false;
 }
};
