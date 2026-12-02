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
 const system='You choreograph 2D hierarchical puppets. Return a JSON object with keys array, 2 to 60 full key poses {t,x,y,angles}. Start at t=0. Strictly increasing seconds, finish within 60 seconds. x,y are stage translations in units of performer height relative to start, right/down positive. angles maps exact provided joint IDs to clockwise degrees relative to parent and rest. Missing angles at each pose mean zero. Use supplied rest coordinates to find bend directions. Make every requested beat visible, including anticipation, repetitions, travel and holds as appropriate. Foot plants should remain stable. For a held pose duplicate it later. Interpolation is linear. End at the desired final pose. No executable code.';
 const messages=[{role:'system',content:system},{role:'user',content:JSON.stringify({instruction,joints,width,height})}];
 trace.request={model:'gpt-4.1-mini',messages,response_format:{type:'json_object'}};
 trace.stage='OpenAI request';
 const res=await fetch('https://api.openai.com/v1/chat/completions',{method:'POST',headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},body:JSON.stringify(trace.request)});
 const data=await readProvider(res,trace);
 if(!res.ok)return reply({error:cleanText(data.error?.message||'Movement request failed',secret)},res.status);
 trace.reply=data.choices?.[0]?.message?.content??null;
 trace.finishReason=data.choices?.[0]?.finish_reason;
 trace.stage='Movement validation';
 const raw=JSON.parse(trace.reply)?.keys,ids=new Set(joints.map(p=>p.id));let prev=-1;
 if(!Array.isArray(raw)||raw.length<2||raw.length>60)throw Error('Invalid choreography');
 const keys=raw.map((k,i)=>{if(!Number.isFinite(k.t)||k.t<=prev||k.t>60||(!i&&k.t!==0))throw Error('Invalid timing');prev=k.t;const angles={};for(const [id,v] of Object.entries(k.angles||{})){if(!ids.has(id)||!Number.isFinite(v)||Math.abs(v)>360)throw Error('Invalid pose');angles[id]=v}const coordinate=v=>{v=v??0;if(!Number.isFinite(v)||Math.abs(v)>4)throw Error('Invalid position');return v};return {t:k.t,x:coordinate(k.x),y:coordinate(k.y),angles}});
 return reply({keys})
 }catch(error){return Response.json({error:cleanText(error.message,secret),trace:scrub(trace)},{status:502,headers:{'Cache-Control':'no-store'}})}
}
// Puppet atlases and their revisions require image editing and transparent output.
const supportsStudioImages=id=>typeof id==='string'&&/^gpt-image-2\.[56]-(sunburst|flare)(-\d{4}-\d{2}-\d{2})?$/.test(id);
async function listImageModels(request){
 const reply=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store'}});
 if(request.method!=='POST'||request.headers.get('Origin')!==PAGES_ORIGIN)return reply({error:'Submit from the studio.'},403);
 const key=request.headers.get('X-Studio-Key');if(!key)return reply({error:'Enter your project key.'},401);
 try{
  const response=await fetch('https://api.openai.com/v1/models',{headers:{Authorization:'Bearer '+key}});
  const data=await response.json();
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
 let {kind,brief,style,guide,slots,revision,model='gpt-image-2.6-flare'}=await request.json();if(!['character','background'].includes(kind)||typeof brief!=='string'||brief.length>6000)return json({error:'Use a request under 6,000 characters.'},400);
 const actor=kind==='character',prompt=actor?'Create a production-ready transparent character puppet PARTS ATLAS matching the supplied registration template exactly. Replace the template artwork with this requested character: '+brief+'. Art style: '+style+'. Keep same grid, facing, slot occupancy, scale relative to each cell, orientations and segment proportions. Draw each entire isolated body piece within its individual cell with 12% transparent gutter. Round off hidden joints with matching texture. No letters, labels, background, cast shadows or assembled figure. Slots read left to right then top to bottom: '+slots.join(', ')+'. '+(revision?'Preserve matching identity and existing details except the requested changes.':'Use the reference only for registration and layout; replace its character design.'):'Create a wide scenic stage background: '+brief+'. Art direction: '+style+'. Leave clear ground across lower third for performers. No actors, labels, or text. '+(revision?'Revise the supplied backdrop, preserving unrelated details.':'');
 if(!supportsStudioImages(model))return json({error:'Refresh the image-model list and choose a compatible model.'},400);
 const args={model,prompt,size:actor?'1024x1024':'1536x1024',background:actor?'transparent':'opaque',quality:'medium'};
 trace.request={...args,referenceImage:guide?'Attached (bytes omitted)':'None'};
 let headers={Authorization:'Bearer '+key},body;if(guide){if(typeof guide!=='string'||guide.length>18000000)return json({error:'Reference image is too large.'},413);let m=guide.match(/^data:(image\/(?:png|webp|jpeg));base64,([\s\S]+)$/);if(!m)return json({error:'Unsupported reference image.'},400);body=new FormData();for(let [k,v] of Object.entries(args))body.append(k,v);let bytes=Uint8Array.from(atob(m[2]),c=>c.charCodeAt(0));body.append('image',new Blob([bytes],{type:m[1]}),'reference.'+m[1].split('/')[1])}else{body=JSON.stringify(args);headers['Content-Type']='application/json'}
 trace.stage='OpenAI request';
 const response=await fetch('https://api.openai.com/v1/images/'+(guide?'edits':'generations'),{method:'POST',headers,body});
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
