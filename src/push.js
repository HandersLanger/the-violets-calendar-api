// Server-only FCM and preference handling. No private keys in browser code.
export const filters=Object.freeze({rehearsal:true,pending:true,confirmed:true,rehearsalReminder:true,calendarChange:true,calendarNew:true,chat:true,topic:true,reply:true,taskNew:true,taskAssigned:true,taskDue:true,taskDone:false,beerDuty:true,wineDuty:true});
const base='https://handerslanger.github.io/the-violets-backstage/';
const cleanFilters=x=>Object.fromEntries(Object.entries(filters).map(([k,v])=>[k,typeof x?.[k]==='boolean'?x[k]:v]));
const HOUR=3600000,DAY=24*HOUR;
const day=(ms)=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Berlin',year:'numeric',month:'2-digit',day:'2-digit'}).format(ms);
const time=(ms)=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Berlin',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(ms);
function eventTime(e){if(!e.date)return NaN;const raw=Date.parse(e.date+'T'+(e.start||'09:00')+':00Z');if(!Number.isFinite(raw))return NaN;let utc=raw;for(let i=0;i<2;i++){const local=Date.parse(day(utc)+'T'+time(utc)+':00Z');utc+=raw-local}return utc}
const stamp=x=>Date.parse(x||'')||0;
const datePlus=(d,n)=>new Date(Date.parse(d+'T00:00:00Z')+n*DAY).toISOString().slice(0,10);
const key=(...v)=>v.join('|');
const memberOk=m=>m?.active===true&&m.role!=='guest';
const content=(title,body,area)=>({title,body,area});
export async function sendFCM(project,token,target,notice){
 const url=base+'?push='+encodeURIComponent(notice.area);
 const r=await fetch('https://fcm.googleapis.com/v1/projects/'+project+'/messages:send',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({message:{token:target,notification:{title:notice.title,body:notice.body},webpush:{headers:{TTL:'3600'},notification:{icon:base+'icon.svg',tag:notice.tag||'violets-'+notice.area},fcm_options:{link:url}}}})});
 if(r.ok)return true;const err=await r.json().catch(()=>({}));if(err.error?.details?.some(d=>d.errorCode==='UNREGISTERED'))return false;throw Error('FCM HTTP '+r.status);
}
export function pushApi({project,access,dbGet,patch,json,authenticate}){
 return async function(request,env){
  try{
   const uid=await authenticate(request);if(!uid)return json({error:'Nicht angemeldet'},401);
   const id=request.headers.get('X-Push-Device')||'';
   if(!/^[a-f0-9-]{36}$/i.test(id))return json({error:'Gerätekennung fehlt'},400);
   const token=await access(env);if(!memberOk(await dbGet('users/'+uid,token)))return json({error:'Kein Bandzugang'},403);
   const prefPath='pushPreferences/'+uid,devicePath='pushDevices/'+id;
   let pref=await dbGet(prefPath,token),device=await dbGet(devicePath,token);
   if(request.method==='POST'){
    const b=await request.json();if(b.action==='settings'){if(typeof b.enabled!=='boolean'||!b.filters||typeof b.filters!=='object'||Array.isArray(b.filters)||Object.entries(b.filters).some(([k,v])=>!(k in filters)||typeof v!=='boolean'))return json({error:'Ungültige Einstellungen'},400);const merged=cleanFilters({...pref?.filters,...b.filters});await patch(prefPath,{enabled:b.enabled,filters:merged},token);pref={enabled:b.enabled,filters:merged}}
    else if(b.action==='device'){if(b.token!==null&&(typeof b.token!=='string'||b.token.length<20||b.token.length>4096))return json({error:'Ungültiger Gerätetoken'},400);if(b.token===null&&device?.uid!==uid)return json({error:'Fremdes Gerät'},403);if(b.token!==null&&device&&device.uid!==uid)return json({error:'Gerät ist einem anderen Benutzer zugeordnet. Bitte vorher abmelden.'},409);await patch(devicePath,{uid,token:b.token||'',active:!!b.token},token);device={uid,token:b.token,active:!!b.token}}
    else if(b.action==='test'){if(!pref?.enabled||device?.uid!==uid||!device.active||!device.token)return json({error:'Dieses Gerät ist nicht aktiviert'},400);if(Date.now()-Number(device.testAt||0)<60000)return json({error:'Bitte eine Minute warten'},429);await patch(devicePath,{uid,token:device.token,active:true,testAt:String(Date.now())},token);const sent=await sendFCM(project,token,device.token,{...content('THE VIOLETS BACKSTAGE','Push-Test erfolgreich übergeben. 🤘','home'),tag:'violets-test'});if(!sent){await patch(devicePath,{uid,token:'',active:false},token);return json({error:'Gerätetoken abgelaufen. Bitte erneut aktivieren.'},409)}}
    else return json({error:'Ungültige Aktion'},400);
   }
   return json({enabled:pref?.enabled===true,filters:cleanFilters(pref?.filters),device:device?.uid===uid&&device.active===true});
  }catch(e){console.error('Push API failure',e.message);return json({error:'Push-Dienst nicht verfügbar'},503)}
 }
}
// Pure event evaluation; no notification text from private records is exposed on lock screens.
export function evaluate({now,members,events,attendance,availability,proposalVotes,jams,tasks,chat,topics,replies,previous}){
 const today=day(now),clock=time(now),active=members.filter(memberOk),ids=active.map(m=>m.id),signals=[];
 const out=(type,id,uid,notice,actor)=>{if(uid!==actor&&ids.includes(uid))signals.push({key:key(type,id,uid),type,uid,notice})};
 const all=(type,id,notice,actor)=>ids.forEach(uid=>out(type,id,uid,notice,actor));
 const prior=previous?.view||{},since=Number(previous?.at||now);
 const next={events:{},tasks:{},proposals:{}};
 const eventNotice=(title,e)=>content(title,(e.date||'')+' '+(e.start||'')+' · '+(e.type==='rehearsal'?'Probe':e.type==='gig'?'Auftritt':'Termin'),'calendar');
 const repliesFor=e=>attendance.filter(a=>a.eventId===e.id);
 for(const e of events){if(e.date<today||e.date>datePlus(today,365))continue;const statuses=Object.fromEntries(repliesFor(e).map(a=>[a.uid,a.status]));const confirmed=ids.length>0&&ids.every(uid=>statuses[uid]==='yes');const sig=JSON.stringify([e.title,e.type,e.date,e.start,e.end,e.endDate,e.location,e.allDay]);next.events[e.id]={sig,confirmed,date:e.date,type:e.type};
  const old=prior.events?.[e.id],created=stamp(e.createdAt),updated=stamp(e.updatedAt);if(previous&&!old&&created>since){const type=e.type==='rehearsal'?(confirmed?'confirmed':'rehearsal'):'calendarNew';all(type,e.id,eventNotice(type==='confirmed'?'4 von 4 – Probe bestätigt!':type==='rehearsal'?'Neue Probenanfrage':'Neuer Termin',e),e.createdBy)}
  if(old&&old.sig!==sig&&updated>since)all('calendarChange',key(e.id,updated),eventNotice('Termin geändert',e),e.updatedBy);
  if(old&&!old.confirmed&&confirmed&&e.type==='rehearsal')all('confirmed',key(e.id,updated),eventNotice('4 von 4 – Probe bestätigt!',e),repliesFor(e).sort((a,b)=>stamp(b.updatedAt)-stamp(a.updatedAt))[0]?.uid);
  const till=eventTime(e)-now;if(till>0){for(const uid of ids){if(created&&now-created>=DAY&&now-created<7*DAY&&!['yes','no'].includes(statuses[uid]))out('pending',e.id,uid,eventNotice('Deine Rückmeldung fehlt noch',e));if(statuses[uid]==='yes'&&(e.type==='rehearsal'&&confirmed||e.type==='gig'))for(const hours of e.type==='rehearsal'?[24,2]:[24])if(till<=hours*HOUR&&till>(hours*HOUR-2*HOUR>0?hours*HOUR-2*HOUR:0))out('rehearsalReminder',key(e.id,hours,e.date,e.start),uid,eventNotice('Bald geht’s los!',e));}}
 }
 if(previous)for(const [id,e] of Object.entries(prior.events||{}))if(!next.events[id]&&e.date>=today)all('calendarChange',key(id,'removed'),content('Termin abgesagt','Ein Termin wurde aus dem Kalender entfernt.','calendar'));
 const slots={morning:[10,14],afternoon:[16,20],evening:[18,22],all:[0,24]};const fmt=h=>String(h).padStart(2,'0')+':00';
 for(const d of new Set(availability.map(a=>a.date))){if(d<today||d>datePlus(today,365)||events.some(e=>e.type==='rehearsal'&&e.date<=d&&(e.endDate||e.date)>=d))continue;const a=ids.map(uid=>availability.find(v=>v.uid===uid&&v.date===d));if(!ids.length||a.some(v=>!v||v.status!=='yes'))continue;
  let ranges=[],start=-1;for(let h=0;h<=24;h++){const yes=h<24&&(d!==today||fmt(h)>=clock)&&a.every(v=>(v.slots||[]).some(s=>slots[s]&&h>=slots[s][0]&&h<slots[s][1]));if(yes&&start<0)start=h;if(!yes&&start>=0){if(h-start>=2)ranges.push([start,h]);start=-1}}ranges.sort((a,b)=>(b[1]-b[0])-(a[1]-a[0])||a[0]-b[0]);if(!ranges.length)continue;
  const [a0,b0]=ranges[0],id=d+'_'+fmt(a0).replace(':','')+'_'+fmt(b0).replace(':','')+'_'+[...ids].sort().join('_');const vote=proposalVotes.find(v=>v.id===id);next.proposals[id]=prior.proposals?.[id]||now;for(const uid of ids)if(!vote?.votes?.[uid]){if(previous&&!prior.proposals?.[id])out('rehearsal',id,uid,content('Neue Probenmöglichkeit',d+' · '+fmt(a0)+' Uhr','home'));if(now-next.proposals[id]>=DAY&&now-next.proposals[id]<7*DAY)out('pending',id,uid,content('Probenabstimmung noch offen',d+' · '+fmt(a0)+' Uhr','home'))}
 }
 for(const j of jams){if(j.date<today)continue;const confirmed=Object.values(j.votes||{}).filter(v=>v==='yes').length>=2,old=prior.events?.['jam_'+j.id];next.events['jam_'+j.id]={sig:'jam',confirmed,date:j.date,type:'jam'};if(previous&&!old&&stamp(j.createdAt)>since)for(const uid of j.invitees||[])out('rehearsal','jam_'+j.id,uid,content('Neue Jam Session','Eine Einladung wartet auf dich.','rehearsal'),j.createdBy);}
 for(const t of tasks){const old=prior.tasks?.[t.id],due=[t.due,events.find(e=>e.id===t.event)?.date].filter(Boolean).sort()[0];next.tasks[t.id]={assignee:t.assignee||'',done:!!t.done};const targets=t.assignee==='band'?ids:t.assignee?[t.assignee]:[];
  if(previous&&!old&&stamp(t.createdAt)>since){for(const uid of ids)out(targets.includes(uid)?'taskAssigned':'taskNew',t.id,uid,content(targets.includes(uid)?'Neue Aufgabe für dich':'Neue Mission','Öffne Mission Control.','mission'),t.createdBy)}
  else if(old&&old.assignee!==t.assignee)for(const uid of targets)out('taskAssigned',key(t.id,stamp(t.updatedAt)),uid,content('Aufgabe zugewiesen','Öffne Mission Control.','mission'),t.updatedBy);
  if(old&&!old.done&&t.done)all('taskDone',key(t.id,stamp(t.updatedAt)),content('Mission abgeschlossen','Eine Aufgabe wurde erledigt.','mission'),t.updatedBy);
  if(!t.done&&due){for(const uid of targets){if(due===datePlus(today,1))out('taskDue',key(t.id,due,'soon'),uid,content('Mission läuft bald ab','Morgen endet eine Frist.','mission'));if(due===datePlus(today,-1))out('taskDue',key(t.id,due,'late'),uid,content('Mission überfällig','Eine Frist ist abgelaufen.','mission'))}}
 }
 for(const m of chat)if(stamp(m.createdAt)>since)all('chat',m.id,content('Backstage Talk','Da hat jemand was zu sagen.','talk'),m.uid);
 for(const n of topics)if(stamp(n.createdAt)>since)all('topic',n.id,content('Neues Gesprächsthema','Eine neue Notiz wartet auf dich.','board'),n.createdBy);
 for(const n of replies)if(stamp(n.createdAt)>since)all('reply',n.id,content('Neue Antwort','Es gibt einen neuen Kommentar im Blackboard.','board'),n.uid);
 return {signals,view:next};
}

// Only the person on duty receives a reminder or emergency alert. Existing roles mirror the app.
const BEER_PEOPLE={'HJ6chfXkfAZLqfzeLo4sqWorYgb2':'hannes','AbyjNT8YSLOgGFU1E8ELFtHes6F2':'stefan','Dk74SJO7sScf6aUIj5ETHsD5EXj2':'stefan'};
export function beverageSignals({now,members,events,attendance,beer,wine}){
 const active=members.filter(memberOk),ids=active.map(m=>m.id),signals=[];
 const rehearsals=events.filter(e=>e.type==='rehearsal'&&eventTime(e)>now&&ids.length===4&&ids.every(uid=>attendance.some(a=>a.eventId===e.id&&a.uid===uid&&a.status==='yes'))).sort((a,b)=>eventTime(a)-eventTime(b));
 const next=rehearsals[0],start=next?eventTime(next):NaN;
 for(const [type,state,people,title,area] of [
  ['beerDuty',beer,m=>BEER_PEOPLE[m.id],'🍺 BIERNOT!','beer'],
  ['wineDuty',wine,m=>m.name==='Jessy'?'jessy':m.name==='Morske'?'morske':'','🍷 WEINNOT!','wine']
 ]){
  if(!state?.current)continue;
  const recipients=active.filter(m=>people(m)===state.current);
  const emit=(id,notice)=>recipients.forEach(m=>signals.push({key:key(type,id,m.id),type,uid:m.id,notice}));
  const request=stamp(state.requestedAt);
  if(state.emergency===true&&request)emit(key('emergency',request,state.current),content(title,'Die Getränkeversorgung ist noch offen! Du bist dran. 🤘',area));
  if(!next||!Number.isFinite(start))continue;
  const till=start-now,completed=stamp(state.lastCompletedAt);
  // A completion in the 24-hour reminder window means the supply for this rehearsal is already confirmed.
  if(completed>=start-DAY&&completed<=now)continue;
  const date=next.date+' · '+(next.start||'');
  if(till<=DAY&&till>2*HOUR)emit(key('reminder',next.id,state.current),content(area==='beer'?'🍺 BIERDIENST':'🍷 WEINDIENST','Morgen bzw. bald ist Probe! Du bist für die Getränkeversorgung dran. '+date,area));
  if(state.emergency===true&&till<=2*HOUR&&till>0)emit(key('urgent',next.id,state.current),content(title,'Gleich ist Probe und die Getränkeversorgung ist noch offen! '+date,area));
 }
 return signals;
}

export function groupNotifications(signals,prefs,devices,seen,now){
 const pending=new Map();for(const s of signals){if(seen[s.key])continue;if(!prefs[s.uid]?.enabled||cleanFilters(prefs[s.uid].filters)[s.type]!==true)continue;const k=key(s.uid,s.type);if(!pending.has(k))pending.set(k,[]);pending.get(k).push(s)}
 const batches=[];for(const [k,list] of pending){const initial=list[0],isDuty=initial.type==='beerDuty'||initial.type==='wineDuty',s=isDuty?(list.find(x=>x.key.startsWith(initial.type+'|urgent|'))||list.find(x=>x.key.startsWith(initial.type+'|emergency|'))||initial):initial,targets=devices.filter(d=>d.uid===s.uid&&d.active&&d.token);if(!targets.length)continue;batches.push({k,signals:list,devices:targets,notice:{...s.notice,body:s.type==='chat'?'Da hat jemand was zu sagen.':isDuty?s.notice.body:list.length>1?list.length+' neue Hinweise in Backstage.':s.notice.body,tag:'violets-'+s.type}})}return batches;
}
export function makeCron({project,access,dbGet,patch,readQuery}){
 return async function(env){
  const token=await access(env),now=Date.now(),today=day(now),state=await dbGet('pushInternal/state',token);let previous=null;try{previous=state?.data?JSON.parse(state.data):null}catch{}
  const query=(name,field,op,value,limit=150)=>readQuery(name,field,op,value,limit,token);
  const prefs=await query('pushPreferences','enabled','EQUAL',true,12);if(!prefs.length)return;
  // Bound each scan and never treat a truncated calendar as a deletion.
  const since=new Date(previous?.at||now).toISOString();
  const [members,devices,events,availability,proposalVotes,jams,tasks,topics,replies]=await Promise.all([
   query('users','active','EQUAL',true,12),query('pushDevices','active','EQUAL',true,12),
   query('calendar','date','GREATER_THAN_OR_EQUAL',today,60),query('availability','date','GREATER_THAN_OR_EQUAL',today,60),
   query('proposalVotes','date','GREATER_THAN_OR_EQUAL',today,60),query('jamSessions','date','GREATER_THAN_OR_EQUAL',today,20),query('tasks',null,null,null,60),
   query('blackboard','createdAt','GREATER_THAN',{timestampValue:since},20),query('boardComments','createdAt','GREATER_THAN',{timestampValue:since},20)
  ]);
  if(events.length>=60||availability.length>=60||proposalVotes.length>=60||tasks.length>=60||topics.length>=20||replies.length>=20||jams.length>=20||devices.length>=12||members.length>=12||prefs.length>=12){console.error('Push scan exceeded safe query bounds; not advancing state');return}
  // Attendance has no date field. Query the upcoming event IDs, not historic responses.
  const chunks=[];for(let i=0;i<events.length;i+=20)chunks.push(events.slice(i,i+20).map(e=>({stringValue:e.id})));
  const responsePages=await Promise.all(chunks.map(values=>query('attendance','eventId','IN',{arrayValue:{values}},100)));
  if(responsePages.some(x=>x.length>=100)){console.error('Push attendance query exceeded safe bound');return}
  const attendance=responsePages.flat();
  const {signals,view}=evaluate({now,members,events,attendance,availability,proposalVotes,jams,tasks,chat:[],topics,replies,previous});
  const [beer,wine]=await Promise.all([dbGet('beerDuty/status',token),dbGet('wineDuty/status',token)]);
  signals.push(...beverageSignals({now,members,events,attendance,beer,wine}));
  const seen=Object.fromEntries(Object.entries(previous?.seen||{}).filter(([,at])=>now-at<8*DAY));
  // Mark disabled/non-deliverable signals seen so enabling settings never floods old events.
  const prefsBy=Object.fromEntries(prefs.map(p=>[p.id,p]));
  const batches=groupNotifications(signals,prefsBy,devices,seen,now);
  const attempted=new Set();let sends=0;if(batches.reduce((n,b)=>n+b.devices.length,0)>20){console.error('Push batch cap reached');return}for(const b of batches){for(const d of b.devices){const ok=await sendFCM(project,token,d.token,b.notice);sends++;if(!ok)await patch('pushDevices/'+d.id,{uid:d.uid,token:'',active:false},token)}for(const s of b.signals)attempted.add(s.key)}
  for(const s of signals)seen[s.key]=now;
  const data=JSON.stringify({at:now,view,seen});if(data.length>600000)throw Error('Push state too large');await patch('pushInternal/state',{data},token);
 }
}

// Independent five-minute chat scan. Empty intervals use only one query and one checkpoint.
// A backlog is processed in bounded chunks; FCM tags replace the existing chat notification.
export function makeChatCron({project,access,dbGet,patch,readQuery}){
 return async function(env){
  const token=await access(env),now=Date.now(),state=await dbGet('pushInternal/chat',token);
  if(!state?.at){await patch('pushInternal/chat',{at:String(now)},token);return}
  const since=Math.max(Number(state.at)||now,now-30*60000);
  const recent=await readQuery('chatMessages','createdAt','GREATER_THAN',{timestampValue:new Date(since).toISOString()},40,token);
  const chat=recent.filter(m=>stamp(m.createdAt)<=now);
  const checkpoint=recent.length>=40&&chat.length?Math.max(...chat.map(m=>stamp(m.createdAt))):now;
  if(!chat.length){await patch('pushInternal/chat',{at:String(checkpoint)},token);return}
  const [members,prefs,devices]=await Promise.all([
    readQuery('users','active','EQUAL',true,12,token),
    readQuery('pushPreferences','enabled','EQUAL',true,12,token),
    readQuery('pushDevices','active','EQUAL',true,12,token)
  ]);
  if(members.length>=12||prefs.length>=12||devices.length>=12)throw Error('Chat push device/member cap');
  const {signals}=evaluate({now,members,events:[],attendance:[],availability:[],proposalVotes:[],jams:[],tasks:[],chat,topics:[],replies:[],previous:{at:since,view:{}}});
  const batches=groupNotifications(signals,Object.fromEntries(prefs.map(p=>[p.id,p])),devices,{},now);
  for(const b of batches)for(const d of b.devices){
    if(!await sendFCM(project,token,d.token,b.notice))await patch('pushDevices/'+d.id,{uid:d.uid,token:'',active:false},token)
  }
  await patch('pushInternal/chat',{at:String(checkpoint)},token);
 }
}
