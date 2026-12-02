function cleanText(text,key){
 let value=String(text);if(key)value=value.split(key).join('[redacted]');
 return value.replace(/sk-[a-zA-Z0-9_*-]{4,}/g,'[redacted]').replace(/data:image[/][^;]+;base64,[a-zA-Z0-9+/=]+/gi,'[image omitted]');
}
async function readProvider(response,trace){
 trace.httpStatus=response.status;trace.requestId=response.headers.get('x-request-id');
 const data=await response.json();
 if(data.error){const {message,type,code,param}=data.error;trace.providerError={message,type,code,param}}
 return data
}
async function motion(request){
 const trace={stage:'Request validation'};
 const secret=request.headers.get('X-Studio-Key')||'';
 const scrub=value=>JSON.parse(JSON.stringify(value,(_,v)=>typeof v==='string'?cleanText(v,secret):v));
 try{

 const reply=(data,status=200)=>Response.json({...data,trace:scrub(trace)},{status,headers:{'Cache-Control':'no-store'}});
 if(request.method!=='POST'||request.headers.get('Origin')!==PAGES_ORIGIN)return reply({error:'Submit from the studio.'},403);
 const key=request.headers.get('X-Studio-Key');if(!key)return reply({error:'Enter your project key.'},401);
 const {instruction,joints,width,height}=await request.json();
 if(typeof instruction!=='string'||!instruction.trim()||instruction.length>3000||!Array.isArray(joints)||!joints.length||joints.length>150)return reply({error:'Invalid movement request or rig.'},400);
 const ids=new Set(joints.map(joint=>joint.id));
 if(ids.size!==joints.length||[...ids].some(id=>typeof id!=='string'||!id))return reply({error:'The rig needs unique joint IDs.'},400);
 const object=properties=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
 const number={type:'number'};
 const pose=object({t:number,x:number,y:number,angles:{type:'array',items:object({id:{type:'string',enum:[...ids]},degrees:number})}});
 const schema=object({keys:{type:'array',items:pose}});
 const system='Choreograph a 2D puppet. Return {"keys":[...]} with 2 to 60 poses {t,x,y,angles}. Begin at t=0, increase time strictly and finish within 60 seconds. x and y are stage translations in performer heights, positive right and down, from -4 to 4. angles is an array of {id,degrees} using exact rig joint IDs and one entry per joint. Degrees are clockwise relative to parent and rest, from -360 to 360. Omitted joints are at rest. Match requested repetition counts exactly, including the number of airborne peaks for jumps. Use anticipation and recovery. Duplicate a pose at a later time to hold it. The studio interpolates linearly.';
 const messages=[{role:'system',content:system},{role:'user',content:JSON.stringify({instruction,joints,width,height})}];
 trace.request={model:'gpt-4.1-mini',messages,response_format:{type:'json_schema',json_schema:{name:'puppet_choreography',strict:true,schema}}};
 trace.stage='OpenAI request';
 const res=await fetch('https://api.openai.com/v1/chat/completions',{method:'POST',headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},body:JSON.stringify(trace.request)});
 const data=await readProvider(res,trace);
 if(!res.ok)return reply({error:cleanText(data.error?.message||'Movement request failed',secret)},res.status);
 trace.reply=data.choices?.[0]?.message?.content??null;
 trace.finishReason=data.choices?.[0]?.finish_reason;
 trace.stage='Movement validation';
 const refusal=data.choices?.[0]?.message?.refusal;
 if(refusal){trace.refusal=refusal;throw Error('OpenAI declined the movement request: '+refusal)}
 if(!trace.reply)throw Error('OpenAI returned no movement poses.');
 const decoded=JSON.parse(trace.reply);
 // Recover replies produced under the previous loose JSON contract.
 const raw=Array.isArray(decoded)?decoded:decoded?.keys??decoded?.array??decoded?.keyframes;
 if(!Array.isArray(raw)||raw.length<2||raw.length>60)throw Error('Expected 2 to 60 movement poses.');
 let previous=-1;
 const keys=raw.map((pose,index)=>{
  const label='Pose '+(index+1);
  if(!Number.isFinite(pose?.t)||pose.t<=previous||pose.t>60||(!index&&pose.t!==0))throw Error(label+' has invalid timing. Start at 0 and use increasing times.');
  previous=pose.t;
  const entries=Array.isArray(pose.angles)
   ? pose.angles.map(joint=>[joint?.id,joint?.degrees])
   : Object.entries(pose.angles||{});
  const seen=new Set();
  for(const [id,value] of entries){
   if(!ids.has(id)||seen.has(id)||!Number.isFinite(value)||Math.abs(value)>360)throw Error(label+' has an invalid joint rotation for '+id+'.');
   seen.add(id);
  }
  const coordinate=value=>{
   value=value??0;
   if(!Number.isFinite(value)||Math.abs(value)>4)throw Error(label+' has a stage position outside the supported range.');
   return value;
  };
  return {t:pose.t,x:coordinate(pose.x),y:coordinate(pose.y),angles:Object.fromEntries(entries)};
 });
 return reply({keys})
 }catch(error){return Response.json({error:cleanText(error.message,secret),trace:scrub(trace)},{status:502,headers:{'Cache-Control':'no-store'}})}
}
// Puppet atlases and their revisions require image editing and transparent output.
const supportsStudioImages=id=>typeof id==='string'&&/^gpt-image-2\.[56]-(sunburst|flare)(-\d{4}-\d{2}-\d{2})?$/.test(id);
async function listImageModels(request){
 const trace={stage:'OpenAI model lookup',endpoint:'/v1/models'};
 const reply=(body,status=200)=>Response.json({...body,trace},{status,headers:{'Cache-Control':'no-store'}});
 if(request.method!=='POST'||request.headers.get('Origin')!==PAGES_ORIGIN)return reply({error:'Submit from the studio.'},403);
 const key=request.headers.get('X-Studio-Key');if(!key)return reply({error:'Enter your project key.'},401);
 try{
  const response=await fetch('https://api.openai.com/v1/models',{headers:{Authorization:'Bearer '+key},signal:AbortSignal.timeout(10000)});
  const data=await readProvider(response,trace);
  if(trace.providerError){
   for(const field of Object.keys(trace.providerError)){
    const value=trace.providerError[field];
    if(typeof value==='string')trace.providerError[field]=cleanText(value,key);
   }
  }
  if(!response.ok)return reply({error:cleanText(data.error?.message||'Model lookup failed.',key)},response.status);
  if(!Array.isArray(data.data))return reply({error:'OpenAI returned an invalid model list.'},502);
  return reply({models:[...new Set(data.data.map(model=>model.id).filter(supportsStudioImages))].sort()});
 }catch{return reply({error:'Could not reach OpenAI to load image models.'},502)}
}
async function generate(request,env){
 const trace={stage:'Request validation'};
 const secret=request.headers.get('X-Studio-Key')||'';
 const scrub=value=>JSON.parse(JSON.stringify(value,(_,v)=>typeof v==='string'?cleanText(v,secret):v));
 try{

 const json=(body,status=200)=>Response.json({...body,trace:scrub(trace)},{status,headers:{'Cache-Control':'no-store'}});
 if(request.method!=='POST'||request.headers.get('Origin')!==PAGES_ORIGIN)return json({error:'Open the studio and submit this request there.'},403);
 const key=request.headers.get('X-Studio-Key');if(!key)return json({error:'Enter your own project key under Image generation connection, then try again.'},401);
 const {kind,brief,style,guide,slots,revision,references=[],model='gpt-image-2.6-flare'}=await request.json();
 if(!['character','background'].includes(kind)||typeof brief!=='string'||brief.length>6000)return json({error:'Use a request under 6,000 characters.'},400);
 const actor=kind==='character';
 if(!Array.isArray(references)||references.length>4||(references.length&&(!actor||!guide)))return json({error:'Attach up to four reference images to a character request.'},400);
 if(actor&&!Array.isArray(slots))return json({error:'The character is missing its rig template.'},400);
 const imageInputs=guide?[guide,...references]:[];
 const attachments=[];
 let imageLength=0;
 for(const input of imageInputs){
  if(typeof input!=='string')return json({error:'Unsupported reference image.'},400);
  imageLength+=input.length;
  if(input.length>18000000||imageLength>24000000)return json({error:'Reference images are too large.'},413);
  const match=input.match(/^data:(image\/(?:png|webp|jpeg));base64,([A-Za-z0-9+/]+={0,2})$/);
  if(!match)return json({error:'Unsupported reference image.'},400);
  attachments.push({mime:match[1],encoded:match[2]});
 }
 const subject=brief?'Requested character: '+brief+'. ':'Use the supplied character reference images to identify the character. ';
 const referenceDirection=references.length
  ? 'Image 1 is the rig registration template and controls layout, orientation and proportions. Use images 2 onward as character design references for the face, colors, outfit and distinctive details. Apply the written changes where provided. Ignore the reference backgrounds and poses. '
  : revision?'Preserve the existing identity and details except where the request changes them. ':'Use image 1 only for registration and layout and replace its character design. ';
 const prompt=actor
  ? 'Create a production-ready transparent character puppet PARTS ATLAS. '+subject+'Art style: '+style+'. '+referenceDirection+'Keep the template grid, facing, slot occupancy, scale relative to each cell, orientations and segment proportions. Draw each entire isolated body piece within its own cell with a 12% transparent gutter. Round off hidden joints with matching texture. No letters, labels, background, cast shadows or assembled figure. Slots read left to right then top to bottom: '+slots.join(', ')+'.'
  : 'Create a wide scenic stage background: '+brief+'. Art direction: '+style+'. Leave clear ground across the lower third for performers. No actors, labels, or text. '+(revision?'Revise the supplied backdrop, preserving unrelated details.':'');
 if(!supportsStudioImages(model))return json({error:'Refresh the image-model list and choose a compatible model.'},400);
 const args={model,prompt,size:actor?'1024x1024':'1536x1024',background:actor?'transparent':'opaque',quality:'medium'};
 trace.request={...args,guideAttached:Boolean(guide),referenceCount:references.length};
 const headers={Authorization:'Bearer '+key};
 let body;
 if(attachments.length){
  body=new FormData();
  for(const [name,value] of Object.entries(args))body.append(name,value);
  attachments.forEach(({mime,encoded},index)=>{
   const bytes=Uint8Array.from(atob(encoded),character=>character.charCodeAt(0));
   const filename=(index===0?'guide':'reference-'+index)+'.'+mime.split('/')[1];
   body.append(attachments.length===1?'image':'image[]',new Blob([bytes],{type:mime}),filename);
  });
 }else{
  body=JSON.stringify(args);
  headers['Content-Type']='application/json';
 }
 trace.stage='OpenAI request';
 const response=await fetch('https://api.openai.com/v1/images/'+(attachments.length?'edits':'generations'),{method:'POST',headers,body});
 const data=await readProvider(response,trace);
 if(!response.ok)return json({error:cleanText(data.error?.message||'Image request failed',secret)},response.status);
 trace.stage='Image response';
 const result=data.data?.[0];if(!result?.b64_json)throw Error('OpenAI returned no image.');
 trace.reply={image:'PNG returned (bytes omitted)',revisedPrompt:result.revised_prompt??null};
 return json({image:'data:image/png;base64,'+result.b64_json})
 }catch(error){return Response.json({error:cleanText(error.message,secret),trace:scrub(trace)},{status:502,headers:{'Cache-Control':'no-store'}})}

}
const PAGES_ORIGIN='https://markplaga.github.io';
export default {async fetch(request){
 const path=new URL(request.url).pathname;
 if(!['/api/image','/api/motion','/api/models'].includes(path))return new Response('Cutout Studio API',{status:path==='/'?200:404});
 if(request.headers.get('Origin')!==PAGES_ORIGIN)return new Response('Origin denied',{status:403});
 const headers={'Access-Control-Allow-Origin':PAGES_ORIGIN,'Access-Control-Allow-Methods':'POST, OPTIONS','Access-Control-Allow-Headers':'Content-Type, X-Studio-Key','Vary':'Origin','Cache-Control':'no-store'};
 if(request.method==='OPTIONS')return new Response(null,{status:204,headers});
 try{const result=await (path==='/api/models'?listImageModels(request):path==='/api/image'?generate(request):motion(request));return new Response(result.body,{status:result.status,headers:{...headers,'Content-Type':'application/json'}})}
 catch{return Response.json({error:'The generation request could not be completed.'},{status:502,headers})}
}}
