const project='the-violets-backstage';
const enc=new TextEncoder();
const b64=b=>btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
let cached=null;
async function access(env){
 if(cached&&cached.exp>Date.now()+60000)return cached.token;
 const sa=JSON.parse(env.FIREBASE_SERVICE_ACCOUNT);
 if(sa.project_id!==project||!sa.client_email||!sa.private_key)throw Error('configuration');
 const now=Math.floor(Date.now()/1000);
 const unsigned=b64(enc.encode(JSON.stringify({alg:'RS256',typ:'JWT'})))+'.'+b64(enc.encode(JSON.stringify({iss:sa.client_email,scope:'https://www.googleapis.com/auth/datastore',aud:'https://oauth2.googleapis.com/token',iat:now,exp:now+3600})));
 const pem=sa.private_key.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g,'');
 const key=await crypto.subtle.importKey('pkcs8',Uint8Array.from(atob(pem),c=>c.charCodeAt(0)),{name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['sign']);
 const assertion=unsigned+'.'+b64(await crypto.subtle.sign('RSASSA-PKCS1-v1_5',key,enc.encode(unsigned)));
 const res=await fetch('https://oauth2.googleapis.com/token',{method:'POST',body:new URLSearchParams({grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer',assertion})});
 if(!res.ok)throw Error('oauth');
 const data=await res.json();if(!data.access_token)throw Error('oauth');
 cached={token:data.access_token,exp:Date.now()+Number(data.expires_in||3600)*1000};return cached.token;
}
const headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Access-Control-Allow-Origin':'https://handerslanger.github.io','Access-Control-Allow-Methods':'GET, POST, OPTIONS','Access-Control-Allow-Headers':'Authorization, Content-Type','Access-Control-Max-Age':'86400'};
export default {async fetch(request,env){
 if(request.method==='OPTIONS')return new Response(null,{status:204,headers});
 const url=new URL(request.url);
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
