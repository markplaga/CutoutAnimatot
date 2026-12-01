async function motion(request){
 const reply=(data,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'no-store'}});
 if(request.method!=='POST'||request.headers.get('Origin')!==PAGES_ORIGIN)return reply({error:'Submit from the studio.'},403);
 const key=request.headers.get('X-Studio-Key');if(!key)return reply({error:'Enter your project key.'},401);
 const {instruction,joints,width,height}=await request.json();
 if(typeof instruction!=='string'||!instruction.trim()||instruction.length>3000||!Array.isArray(joints)||!joints.length||joints.length>150)return reply({error:'Invalid movement request or rig.'},400);
 const system='You choreograph 2D hierarchical puppets. Return a JSON object with keys array, 2 to 60 full key poses {t,x,y,angles}. Start at t=0. Strictly increasing seconds, finish within 60 seconds. x,y are stage translations in units of performer height relative to start, right/down positive. angles maps exact provided joint IDs to clockwise degrees relative to parent and rest. Missing angles at each pose mean zero. Use supplied rest coordinates to find bend directions. Make every requested beat visible, including anticipation, repetitions, travel and holds as appropriate. Foot plants should remain stable. For a held pose duplicate it later. Interpolation is linear. End at the desired final pose. No executable code.';
 const res=await fetch('https://api.openai.com/v1/chat/completions',{method:'POST',headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},body:JSON.stringify({model:'gpt-4.1-mini',response_format:{type:'json_object'},messages:[{role:'system',content:system},{role:'user',content:JSON.stringify({instruction,joints,width,height})}]})});
 if(!res.ok)return reply({error:'Movement generation failed ('+res.status+'). Check your project key and available quota.'},res.status);
 const data=await res.json(),raw=JSON.parse(data.choices[0].message.content).keys,ids=new Set(joints.map(p=>p.id));let prev=-1;
 if(!Array.isArray(raw)||raw.length<2||raw.length>60)throw Error('Invalid choreography');
 const keys=raw.map((k,i)=>{if(!Number.isFinite(k.t)||k.t<=prev||k.t>60||(!i&&k.t!==0))throw Error('Invalid timing');prev=k.t;const angles={};for(const [id,v] of Object.entries(k.angles||{})){if(!ids.has(id)||!Number.isFinite(v)||Math.abs(v)>360)throw Error('Invalid pose');angles[id]=v}const coordinate=v=>{v=v??0;if(!Number.isFinite(v)||Math.abs(v)>4)throw Error('Invalid position');return v};return {t:k.t,x:coordinate(k.x),y:coordinate(k.y),angles}});
 return reply({keys})
}
async function generate(request,env){
 const json=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store'}});
 if(request.method!=='POST'||request.headers.get('Origin')!==PAGES_ORIGIN)return json({error:'Open the studio and submit this request there.'},403);
 const key=request.headers.get('X-Studio-Key');if(!key)return json({error:'Enter your own project key under Image generation connection, then try again.'},401);
 let {kind,brief,style,guide,slots,revision}=await request.json();if(!['character','background'].includes(kind)||typeof brief!=='string'||brief.length>6000)return json({error:'Use a request under 6,000 characters.'},400);
 const actor=kind==='character',prompt=actor?'Create a production-ready transparent character puppet PARTS ATLAS matching the supplied registration template exactly. Replace the template artwork with this requested character: '+brief+'. Art style: '+style+'. Keep same grid, facing, slot occupancy, scale relative to each cell, orientations and segment proportions. Draw each entire isolated body piece within its individual cell with 12% transparent gutter. Round off hidden joints with matching texture. No letters, labels, background, cast shadows or assembled figure. Slots read left to right then top to bottom: '+slots.join(', ')+'. '+(revision?'Preserve matching identity and existing details except the requested changes.':'Use the reference only for registration and layout; replace its character design.'):'Create a wide scenic stage background: '+brief+'. Art direction: '+style+'. Leave clear ground across lower third for performers. No actors, labels, or text. '+(revision?'Revise the supplied backdrop, preserving unrelated details.':'');
 const args={model:'gpt-image-1.5',prompt,size:actor?'1024x1024':'1536x1024',background:actor?'transparent':'opaque',quality:'medium'};
 let headers={Authorization:'Bearer '+key},body;if(guide){if(typeof guide!=='string'||guide.length>18000000)return json({error:'Reference image is too large.'},413);let m=guide.match(/^data:(image\/(?:png|webp|jpeg));base64,([\s\S]+)$/);if(!m)return json({error:'Unsupported reference image.'},400);body=new FormData();for(let [k,v] of Object.entries(args))body.append(k,v);let bytes=Uint8Array.from(atob(m[2]),c=>c.charCodeAt(0));body.append('image',new Blob([bytes],{type:m[1]}),'reference.'+m[1].split('/')[1])}else{body=JSON.stringify(args);headers['Content-Type']='application/json'}
 const response=await fetch('https://api.openai.com/v1/images/'+(guide?'edits':'generations'),{method:'POST',headers,body});let data=await response.json();if(!response.ok)return json({error:response.status===401?'The project key was declined. Replace it under Image generation connection.':response.status===429?'The image service reported a quota or rate limit. Check project billing or try again later.':'The image provider could not complete this request ('+response.status+').'},response.status);
 return json({image:'data:image/png;base64,'+data.data[0].b64_json})
}
const PAGES_ORIGIN='https://markplaga.github.io';
export default {async fetch(request){
 const path=new URL(request.url).pathname;
 if(!['/api/image','/api/motion'].includes(path))return new Response('Cutout Studio API',{status:path==='/'?200:404});
 if(request.headers.get('Origin')!==PAGES_ORIGIN)return new Response('Origin denied',{status:403});
 const headers={'Access-Control-Allow-Origin':PAGES_ORIGIN,'Access-Control-Allow-Methods':'POST, OPTIONS','Access-Control-Allow-Headers':'Content-Type, X-Studio-Key','Vary':'Origin','Cache-Control':'no-store'};
 if(request.method==='OPTIONS')return new Response(null,{status:204,headers});
 try{const result=await (path==='/api/image'?generate(request):motion(request));return new Response(result.body,{status:result.status,headers:{...headers,'Content-Type':'application/json'}})}
 catch{return Response.json({error:'The generation request could not be completed.'},{status:502,headers})}
}}
