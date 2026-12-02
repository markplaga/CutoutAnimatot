(function (root) {
 'use strict';
 const threshold = 1;
 const maxPixels = 8_000_000;
 const maxRegions = 96;
 const core = [['head_torso'], ['head', 'torso']];
 const arm = [['arm_hand'], ['arm', 'hand'], ['upper_arm', 'forearm_hand'], ['upper_arm', 'forearm', 'hand']];
 const leg = [['leg_foot'], ['leg', 'foot'], ['thigh', 'shin_foot'], ['thigh', 'shin', 'foot']];
 const sides = ['right', 'left'];
 const sided = (side, chains) => [...new Set(chains.flat())].map(role => side + '_' + role);
 const roles = [...core.flat(), ...sides.flatMap(side => [...sided(side, arm), ...sided(side, leg)])];
 const names = {
  head_torso:'Head + torso', head:'Head', torso:'Torso', arm_hand:'Whole arm + hand',
  arm:'Upper arm + forearm', upper_arm:'Upper arm', forearm:'Forearm',
  forearm_hand:'Forearm + hand', hand:'Hand', leg_foot:'Whole leg + foot',
  leg:'Thigh + shin', thigh:'Thigh', shin:'Shin', shin_foot:'Shin + foot', foot:'Foot'
 };
 function label(role) {
  const side = sides.find(value => role.startsWith(value + '_'));
  return side ? side[0].toUpperCase() + side.slice(1) + ' ' + names[role.slice(side.length + 1)].toLowerCase() : names[role];
 }

 function detect({width, height, data}) {
  const size = width * height;
  if (size > maxPixels) throw Error('Choose an image with 8 million pixels or fewer.');
  const seen = new Uint8Array(size), queue = new Int32Array(size);
  const regions = [];
  for (let start = 0; start < size; start++) {
   if (seen[start] || data[start * 4 + 3] < threshold) continue;
   let length = 1, x0 = width, y0 = height, x1 = 0, y1 = 0, sx = 0, sy = 0;
   seen[start] = 1;
   queue[0] = start;
   for (let index = 0; index < length; index++) {
    const pixel = queue[index], x = pixel % width, y = Math.floor(pixel / width);
    x0 = Math.min(x0, x); x1 = Math.max(x1, x);
    y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    sx += x; sy += y;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
     const nx = x + dx, ny = y + dy, next = pixel + dy * width + dx;
     if (nx < 0 || ny < 0 || nx >= width || ny >= height || seen[next] || data[next * 4 + 3] < threshold) continue;
     seen[next] = 1; queue[length++] = next;
    }
   }
   // Ignore isolated dust specks. Keep small but coherent features available for review.
   if (length < 4) continue;
   if (regions.length === maxRegions) throw Error('Too many separated regions. Clean up stray pixels or use larger pieces with clear gaps.');
   regions.push({x:x0,y:y0,w:x1-x0+1,h:y1-y0+1,cx:sx/length,cy:sy/length,area:length,pixels:queue.slice(0,length)});
  }
  if (regions.length < 2) throw Error('Separate the pieces with real transparency. This image has fewer than two usable regions.');
  return regions.sort((a,b)=>a.cy-b.cy || a.cx-b.cx);
 }

 function removeWhiteBackground({width,height,data}) {
  const white = p => {
   const i=p*4;
   return Math.min(data[i],data[i+1],data[i+2])>=244;
  };
  const edges=[];
  for(let x=0;x<width;x++)edges.push(x,(height-1)*width+x);
  for(let y=1;y<height-1;y++)edges.push(y*width,y*width+width-1);
  if(edges.some(p=>data[p*4+3]<threshold)||edges.filter(white).length<edges.length*.7)return false;
  const queue=new Int32Array(width*height);
  let length=0;
  function visit(p) {
   if(!data[p*4+3]||!white(p))return;
   data[p*4+3]=0;
   queue[length++]=p;
  }
  edges.forEach(visit);
  for(let i=0;i<length;i++){
   const p=queue[i],x=p%width;
   if(x)visit(p-1);
   if(x<width-1)visit(p+1);
   if(p>=width)visit(p-width);
   if(p<width*(height-1))visit(p+width);
  }
  return true;
 }

 const square = x => x*x;
 const center = p => [p.cx,p.cy];
 const distance = (a,b) => Math.hypot(a[0]-b[0],a[1]-b[1]);
 const diagonal = p => Math.hypot(p.w,p.h);

 function chainScore(parts, pattern, anchor, body, isLeg) {
  const sizes = isLeg ? {leg_foot:1.2,leg:1.05,thigh:.55,shin_foot:.57,shin:.48,foot:.33}
   : {arm_hand:1.02,arm:.9,upper_arm:.48,forearm_hand:.53,forearm:.43,hand:.25};
  let cost = 0, previous = anchor;
  for (let i = 0; i < parts.length; i++) {
   const p = parts[i], role = pattern[i], expected = sizes[role];
   cost += square(Math.log(diagonal(p)/body.scale/expected)) * .56;
   const d = distance(center(p),previous)/body.scale;
   if (!i) cost += square(Math.max(0,d-(expected*.62+.25)))*3;
   else {
    const last = parts[i-1], gap = d-(diagonal(p)+diagonal(last))*.29/body.scale;
    cost += square(Math.max(0,gap-.18))*2;
   }
   if (isLeg) {
    cost += square(Math.max(0,(body.hip-p.cy)/body.scale))*7;
    cost += square(Math.max(0,Math.abs(p.cx-anchor[0])/body.torso.w-.32))*6;
    if (role==='foot') cost += square(Math.max(0,.85-p.w/p.h))*.35;
   } else {
    cost += square(Math.max(0,(p.cy-body.hip)/body.scale-.12))*4;
    if (role==='hand') cost += square(Math.max(0,diagonal(p)/body.scale-.45))*5;
   }
   previous = center(p);
  }
  if(!isLeg && pattern.length===2){
   const [proximal,distal]=parts;
   const ratio=diagonal(distal)/diagonal(proximal);
   const reach=distance(center(distal),anchor)/body.scale;
   const handFit=ratio<.97 && reach>.53;
   if(handFit && pattern[1]!=='hand')cost+=.95;
   if(!handFit && pattern[1]==='hand')cost+=.65;
  }
  return cost;
 }

 function bestSide(parts, side, body) {
  const direction = side==='right'?-1:1;
  const shoulder = [body.torso.cx+direction*body.torso.w*.41,body.shoulder];
  const hip = [body.torso.cx+direction*body.torso.w*.23,body.hip];
  const limbParts = parts.slice().sort((a,b)=>b.area-a.area).slice(0,6);
  const subsets = 1 << limbParts.length;
  let best = {cost:Infinity, pairs:[]};
  for(let mask=0; mask<subsets; mask++) {
   const arms=[],legs=[];
   for(let i=0;i<limbParts.length;i++)(mask&(1<<i)?arms:legs).push(limbParts[i]);
   arms.sort((a,b)=>distance(center(a),shoulder)-distance(center(b),shoulder));
   legs.sort((a,b)=>a.cy-b.cy);
   for(const a of [...arm, []]) for(const l of [...leg, []]) {
    if(a.length!==arms.length || l.length!==legs.length)continue;
    const cost=chainScore(arms,a,shoulder,body,false)+chainScore(legs,l,hip,body,true)
     +(a.length?0:2.4)+(l.length?0:2.4);
    if(cost>=best.cost)continue;
    best={cost,pairs:[...arms.map((p,i)=>[p,side+'_'+a[i]]),...legs.map((p,i)=>[p,side+'_'+l[i]])]};
   }
  }
  return best;
 }

 function suggest(regions) {
  const x0=Math.min(...regions.map(p=>p.x)), x1=Math.max(...regions.map(p=>p.x+p.w));
  const y0=Math.min(...regions.map(p=>p.y)), y1=Math.max(...regions.map(p=>p.y+p.h));
  const mid=(x0+x1)/2, width=x1-x0, height=y1-y0;
  const central=regions.filter(p=>Math.abs(p.cx-mid)<width*.29 && p.cy < y0+height*.66)
   .sort((a,b)=>b.area-a.area).slice(0,5);
  let best = {cost:Infinity, pairs:[]};
  for(const torso of central) for(const head of [null,...central]) {
   if(head && (head===torso || head.cy>=torso.cy || head.y+head.h>torso.y+torso.h*.2 ||
    Math.abs(head.cx-torso.cx)>Math.max(torso.w,head.w)*.4 || head.cy>y0+height*.29))continue;
   const body={
    torso,scale:Math.max(height*.29,torso.h*(head?1:.56)),
    shoulder:torso.y+torso.h*(head?.17:.49),hip:torso.y+torso.h*(torso.h>torso.w*2.25?.97:.88)
   };
   const available=regions.filter(p=>p!==torso && p!==head && p.area>=torso.area*.007);
   const right=bestSide(available.filter(p=>p.cx<torso.cx),'right',body);
   const left=bestSide(available.filter(p=>p.cx>=torso.cx),'left',body);
   const pairs=[[torso,head?'torso':'head_torso'],...(head?[[head,'head']]:[]),...right.pairs,...left.pairs];
   const cost=right.cost+left.cost+square((torso.cx-mid)/width)*8
    +square((torso.y-y0)/height)*3
    +square(Math.log(torso.h/height/(head?.31:.47)))*4
    +available.filter(p=>!pairs.some(([piece])=>p===piece)).reduce((sum,p)=>sum+Math.min(5,p.area/torso.area*12),0)
    +(head ? square((head.cx-torso.cx)/torso.w)*4 : 0);
   if(cost<best.cost)best={cost,pairs};
  }
  return regions.map(region=>best.pairs.find(([r])=>r===region)?.[1]??'');
 }

 function endpoint(part, toward) {
  const dx=toward[0]-part.cx,dy=toward[1]-part.cy;
  const scale=Math.hypot(dx,dy)||1;
  return [part.cx+dx/scale*part.w*.38,part.cy+dy/scale*part.h*.38];
 }

 function build(name, regions, assignment) {
  const marked = new Map();
  assignment.forEach((role,index)=>{
   if(!role)return;
   if(!roles.includes(role)||marked.has(role))throw Error('Assign each anatomical role to only one piece.');
   marked.set(role,regions[index]);
  });
  const bodyRole = marked.has('torso')?'torso':'head_torso';
  const body = marked.get(bodyRole);
  if(!body)throw Error('Assign a Torso or Head + torso before adding the rig.');
  if(marked.has('head_torso')&&(marked.has('head')||marked.has('torso')))throw Error('Choose a combined head and torso or separate pieces.');
  const attached = new Set();
  const parts = [];
  function place(role,parent,pivot,offset) {
   const p = marked.get(role);
   attached.add(role);
   parts.push({id:role,parent,pivot,origin:[p.x+offset[0],p.y+offset[1]],image:p.image});
  }
  place(bodyRole,null,[body.cx,body.y+body.h*.88],[0,0]);
  for(const side of sides) {
   const sign = side==='right'?-1:1;
   const longBody=body.h>body.w*2.25;
   for(const [patterns, x, y] of [[arm,.42,bodyRole==='torso'?.17:.49],[leg,longBody?.29:.23,longBody?.97:.87]]) {
    const all=sided(side,patterns).filter(role=>marked.has(role));
    if(!all.length)continue;
    const pattern=patterns.find(chain=>chain.length===all.length&&chain.every(role=>marked.has(side+'_'+role)));
    if(!pattern)throw Error('Complete or correct the '+side+' '+(patterns===arm?'arm':'leg')+' roles. Combined and separate segments cannot overlap.');
    let target=[body.cx+body.w*x*sign,body.y+body.h*y],parent=bodyRole;
    let source=target;
    pattern.forEach((segment,index)=>{
     const role=side+'_'+segment,p=marked.get(role);
     const proximal=endpoint(p,source);
     const offset=target.map((n,i)=>n-proximal[i]);
     place(role,parent,target,offset);
     parent=role;
     const next=marked.get(side+'_'+pattern[index+1]);
     if(next){
      const distal=endpoint(p,center(next));
      target=distal.map((n,i)=>n+offset[i]);
      source=center(p);
     }
    });
   }
  }
  if(marked.has('head')){
   const head=marked.get('head'),target=[body.cx,body.y+body.h*.12];
   const proximal=endpoint(head,center(body));
   place('head',bodyRole,target,target.map((v,i)=>v-proximal[i]));
  }
  // Children can precede their parents. Draw the torso above the limb attachments.
  parts.sort((a,b)=>(a.id===bodyRole?1:a.id==='head'?2:0)-(b.id===bodyRole?1:b.id==='head'?2:0));
  const left=Math.floor(Math.min(...parts.map(p=>p.origin[0])))-8;
  const top=Math.floor(Math.min(...parts.map(p=>p.origin[1])))-8;
  const right=Math.ceil(Math.max(...parts.map(p=>p.origin[0]+marked.get(p.id).w)))+8;
  const bottom=Math.ceil(Math.max(...parts.map(p=>p.origin[1]+marked.get(p.id).h)))+8;
  for(const part of parts)for(const pair of [part.origin,part.pivot]){pair[0]-=left;pair[1]-=top}
  return {name,width:right-left,height:bottom-top,fps:24,parts,frames:[{angles:{}}]};
 }

 const api={detect,removeWhiteBackground,suggest,build,roles,label,maxPixels};
 if(typeof module==='object'&&module.exports)module.exports=api;
 else root.CutoutPartsImport=api;
})(typeof globalThis==='object'?globalThis:this);
