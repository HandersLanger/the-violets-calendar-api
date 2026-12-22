import {pushApi,makeCron,makeChatCron} from './push.js';
import {defaults,selectEvents,calendarICS} from './calendar-feed.js';
const project='the-violets-backstage';
const enc=new TextEncoder();
const b64=b=>btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
let cached=null;
async function access(env){
 if(cached&&cached.exp>Date.now()+60000)return cached.token;
 const sa=JSON.parse(env.FIREBASE_SERVICE_ACCOUNT);
 if(sa.project_id!==project||!sa.client_email||!sa.private_key)throw Error('configuration');
 const now=Math.floor(Date.now()/1000);
 const unsigned=b64(enc.encode(JSON.stringify({alg:'RS256',typ:'JWT'})))+'.'+b64(enc.encode(JSON.stringify({iss:sa.client_email,scope:'https://www.googleapis.com/auth/datastore https://www.googleapis.com/auth/firebase.messaging',aud:'https://oauth2.googleapis.com/token',iat:now,exp:now+3600})));
 const pem=sa.private_key.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g,'');
 const key=await crypto.subtle.importKey('pkcs8',Uint8Array.from(atob(pem),c=>c.charCodeAt(0)),{name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['sign']);
 const assertion=unsigned+'.'+b64(await crypto.subtle.sign('RSASSA-PKCS1-v1_5',key,enc.encode(unsigned)));
 const res=await fetch('https://oauth2.googleapis.com/token',{method:'POST',body:new URLSearchParams({grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer',assertion})});
 if(!res.ok)throw Error('oauth');
 const data=await res.json();if(!data.access_token)throw Error('oauth');
 cached={token:data.access_token,exp:Date.now()+Number(data.expires_in||3600)*1000};return cached.token;
}
const headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Access-Control-Allow-Origin':'https://handerslanger.github.io','Access-Control-Allow-Methods':'GET, POST, OPTIONS','Access-Control-Allow-Headers':'Authorization, Content-Type, X-Push-Device','Access-Control-Max-Age':'86400'};

const dbBase='https://firestore.googleapis.com/v1/projects/'+project+'/databases/(default)/documents/';
const json=(data,status=200)=>Response.json(data,{status,headers});
const decode=v=>v?.timestampValue??v?.stringValue??v?.booleanValue??v?.integerValue??v?.doubleValue??(v?.arrayValue?(v.arrayValue.values||[]).map(decode):v?.mapValue?Object.fromEntries(Object.entries(v.mapValue.fields||{}).map(([k,x])=>[k,decode(x)])):null);
const unpack=d=>({...Object.fromEntries(Object.entries(d.fields||{}).map(([k,v])=>[k,decode(v)])),id:d.name.split('/').pop()});
const encode=v=>typeof v==='boolean'?{booleanValue:v}:typeof v==='string'?{stringValue:v}:{mapValue:{fields:Object.fromEntries(Object.entries(v).map(([k,x])=>[k,encode(x)]))}};
async function dbGet(path,token){const r=await fetch(dbBase+path,{headers:{Authorization:'Bearer '+token}});if(r.status===404)return null;if(!r.ok)throw Error('Firestore read');return unpack(await r.json())}
async function dbList(name,token){let page='',out=[];do{const r=await fetch(dbBase+name+'?pageSize=300'+(page?'&pageToken='+encodeURIComponent(page):''),{headers:{Authorization:'Bearer '+token}});if(!r.ok)throw Error('Firestore list');const j=await r.json();out.push(...(j.documents||[]).map(unpack));page=j.nextPageToken}while(page);return out}
async function patch(path,data,token){const r=await fetch(dbBase+path,{method:'PATCH',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({fields:Object.fromEntries(Object.entries(data).map(([k,v])=>[k,encode(v)]))})});if(!r.ok)throw Error('Firestore write '+r.status)}
async function authenticate(request){const auth=request.headers.get('Authorization')||'';if(!auth.startsWith('Bearer '))return null;const res=await fetch('https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=AIzaSyCyHqmIhZc6sGNsj1dxPxyCd-SCQ5Dlb_0',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({idToken:auth.slice(7)})});return res.ok?(await res.json()).users?.[0]?.localId||null:null}
async function readQuery(name,field,op,value,limit,token){const q={from:[{collectionId:name}],limit};if(field)q.where={fieldFilter:{field:{fieldPath:field},op,value:typeof value==='object'?value:encode(value)}};const r=await fetch(dbBase.slice(0,-1)+':runQuery',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({structuredQuery:q})});if(!r.ok)throw Error('Push query '+name+' '+r.status);return (await r.json()).filter(x=>x.document).map(x=>unpack(x.document))}
const handlePush=pushApi({project,access,dbGet,patch,json,authenticate}),runPush=makeCron({project,access,dbGet,patch,readQuery}),runChat=makeChatCron({project,access,dbGet,patch,readQuery});
async function linkToken(env,uid,seed){const sa=JSON.parse(env.FIREBASE_SERVICE_ACCOUNT);const key=await crypto.subtle.importKey('raw',enc.encode(sa.private_key),{name:'HMAC',hash:'SHA-256'},false,['sign']);return b64(await crypto.subtle.sign('HMAC',key,enc.encode(uid+':'+seed)))}
async function calendarRoute(request,env,url){
 let stage='route';
 try{
 const feed=url.pathname.match(/^\/feed\/([A-Za-z0-9_-]{1,128})\.([A-Za-z0-9_-]{43})\.ics$/);
 if(feed&&request.method==='GET'){
 const [,uid,provided]=feed,token=await access(env);const prefs=await dbGet('calendarSubscriptions/'+uid,token);
 if(!prefs?.active||!prefs.seed)return new Response('Not found',{status:404,headers});
 const expected=await linkToken(env,uid,prefs.seed);let diff=0;for(let i=0;i<43;i++)diff|=expected.charCodeAt(i)^provided.charCodeAt(i);if(diff)return new Response('Not found',{status:404,headers});
 const member=await dbGet('users/'+uid,token);if(!member?.active||member.role==='guest')return new Response('Not found',{status:404,headers});
 const [members,events,attendance,jams]=await Promise.all(['users','calendar','attendance','jamSessions'].map(n=>dbList(n,token)));
 return new Response(calendarICS(selectEvents({uid,members,events,attendance,jams,filters:prefs.filters})),{headers:{...headers,'Content-Type':'text/calendar; charset=utf-8','Referrer-Policy':'no-referrer'}});
 }
 if(url.pathname!=='/subscription'||!['GET','POST'].includes(request.method))return json({error:'Not found'},404);
 const auth=request.headers.get('Authorization')||'';if(!auth.startsWith('Bearer '))return json({error:'Unauthorized'},401);
 stage='firebase-auth';const lookup=await fetch('https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=AIzaSyCyHqmIhZc6sGNsj1dxPxyCd-SCQ5Dlb_0',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({idToken:auth.slice(7)})});
 if(!lookup.ok)return json({error:'Unauthorized'},401);const uid=(await lookup.json()).users?.[0]?.localId;if(!uid)return json({error:'Unauthorized'},401);
 stage='service-account';const token=await access(env);stage='member-read';const member=await dbGet('users/'+encodeURIComponent(uid),token);if(!member?.active||member.role==='guest')return json({error:'Forbidden'},403);
 stage='subscription-read';const path='calendarSubscriptions/'+encodeURIComponent(uid);let p=await dbGet(path,token)||{active:false,filters:{...defaults},seed:''};
 if(request.method==='POST'){stage='subscription-write';const body=await request.json();if(typeof body.active!=='boolean'||!body.filters||Object.keys(defaults).some(k=>typeof body.filters[k]!=='boolean'))return json({error:'Invalid settings'},400);p={active:body.active,filters:Object.fromEntries(Object.keys(defaults).map(k=>[k,body.filters[k]])),seed:body.rotate===true||!p.seed?b64(crypto.getRandomValues(new Uint8Array(32))):p.seed};const r=await fetch(dbBase+path,{method:'PATCH',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({fields:Object.fromEntries(Object.entries(p).map(([k,v])=>[k,encode(v)]))})});if(!r.ok){const code=r.status;console.error('Firestore subscription write HTTP',code);return json({error:'Calendar service unavailable',stage:'subscription-write',upstreamStatus:code},503)}}
 stage='link-generation';return json({active:p.active,filters:p.filters,link:p.active&&p.seed?url.origin+'/feed/'+uid+'.'+await linkToken(env,uid,p.seed)+'.ics':null});
 }catch{console.error('Calendar subscription failure',stage);return json({error:'Calendar service unavailable',stage},503)}
}

export default {async scheduled(event,env,ctx){ctx.waitUntil(event.cron==='*/5 * * * *'?runChat(env):runPush(env))},async fetch(request,env){
 if(request.method==='OPTIONS')return new Response(null,{status:204,headers});
 const url=new URL(request.url);
 if(url.pathname==='/push'&&['GET','POST'].includes(request.method))return handlePush(request,env);
 if(url.pathname==='/subscription'||url.pathname.startsWith('/feed/'))return calendarRoute(request,env,url);
 if(request.method==='GET'&&(url.pathname==='/'||url.pathname==='/health'))return Response.json({service:'the-violets-calendar-api',status:'setup',calendarReady:false},{headers});
 if(request.method==='POST'&&url.pathname==='/verify'){
 try{
 const auth=request.headers.get('Authorization')||'';if(!auth.startsWith('Bearer '))return new Response('Unauthorized',{status:401,headers});
 const lookup=await fetch('https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=AIzaSyCyHqmIhZc6sGNsj1dxPxyCd-SCQ5Dlb_0',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({idToken:auth.slice(7)})});
 if(!lookup.ok)return new Response('Unauthorized',{status:401,headers});
 const uid=(await lookup.json()).users?.[0]?.localId;if(!uid)return new Response('Unauthorized',{status:401,headers});
 const token=await access(env);
 const base='https://firestore.googleapis.com/v1/projects/'+project+'/databases/(default)/documents/';
 const opts={headers:{Authorization:'Bearer '+token}};
 const user=await fetch(base+'users/'+encodeURIComponent(uid),opts);if(!user.ok)return new Response('Forbidden',{status:403,headers});
 const f=(await user.json()).fields;if(f?.active?.booleanValue!==true||f?.role?.stringValue!=='admin')return new Response('Forbidden',{status:403,headers});
 const checks=await Promise.all(['calendar','attendance','jamSessions'].map(async name=>({collection:name,readable:(await fetch(base+name+'?pageSize=1',opts)).ok})));
 return Response.json({checks,ready:checks.every(x=>x.readable)},{headers});
 }catch{return Response.json({ready:false,error:'Connection check failed'},{status:503,headers})}
 }
 return new Response('Calendar service not configured',{status:503,headers});
}};

