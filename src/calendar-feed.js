// Shared calendar-feed formatter. Input must be server-authorized.
export const defaults={rehearsal:true,jam:true,gig:true,studio:true,other:true,pending:false};
const esc=s=>String(s??'').replace(/\\/g,'\\\\').replace(/\r\n|\r|\n/g,'\\n').replace(/;/g,'\\;').replace(/,/g,'\\,');
const day=s=>String(s).replaceAll('-','');
const next=s=>{const d=new Date(s+'T00:00:00Z');d.setUTCDate(d.getUTCDate()+1);return d.toISOString().slice(0,10)};
const stamp=d=>d.toISOString().replace(/[-:]/g,'').replace(/\.\d{3}Z$/,'Z');
const fold=s=>{let out='',n=0;for(const c of s){const b=new TextEncoder().encode(c).length;if(n+b>75){out+='\r\n ';n=1}out+=c;n+=b}return out};
const validDate=s=>/^\d{4}-\d{2}-\d{2}$/.test(s||'')&&Number.isFinite(Date.parse(s));
const validTime=s=>/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(s||'');
export function selectEvents({uid,members,events,attendance,jams,filters={}}){
 const f={...defaults,...filters},active=members.filter(m=>m.active===true&&m.role!=='guest');
 if(!active.some(m=>m.id===uid))throw Error('Inactive member');
 const response=(id,u)=>attendance.find(a=>a.eventId===id&&a.uid===u)?.status;
 const out=events.filter(e=>{if(!f[e.type]||!['rehearsal','gig','studio','other'].includes(e.type))return false;if(e.type==='gig')return true;if(e.type==='rehearsal')return active.length>0&&active.every(m=>response(e.id,m.id)==='yes');const v=response(e.id,uid);return v==='yes'||(f.pending&&!v)}).map(e=>({...e,tentative:['studio','other'].includes(e.type)&&response(e.id,uid)!=='yes'}));
 if(f.jam)for(const j of jams){if(!j.invitees?.includes(uid))continue;const v=j.votes?.[uid],confirmed=Object.values(j.votes||{}).filter(x=>x==='yes').length>=2;if(v==='yes'&&confirmed||f.pending&&!v)out.push({...j,id:'jam_'+j.id,type:'jam',title:'Jam Session',openEnd:j.end>='22:00',tentative:!(v==='yes'&&confirmed)})}
 return out;
}
export function calendarICS(events,now=new Date()){
 const lines=['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//The Violets//Backstage//DE','CALSCALE:GREGORIAN','METHOD:PUBLISH','X-WR-CALNAME:The Violets - Backstage','X-WR-TIMEZONE:Europe/Berlin','BEGIN:VTIMEZONE','TZID:Europe/Berlin','BEGIN:STANDARD','DTSTART:19701025T030000','RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU','TZOFFSETFROM:+0200','TZOFFSETTO:+0100','TZNAME:CET','END:STANDARD','BEGIN:DAYLIGHT','DTSTART:19700329T020000','RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU','TZOFFSETFROM:+0100','TZOFFSETTO:+0200','TZNAME:CEST','END:DAYLIGHT','END:VTIMEZONE'];
 const labels={rehearsal:'Probe',gig:'Konzert',studio:'Studio',other:'Termin',jam:'Jam Session'};
 for(const e of events){if(!validDate(e.date)||!e.id)continue;const endDate=validDate(e.endDate)&&e.endDate>=e.date?e.endDate:e.date;const label=labels[e.type]||'Termin',extra=String(e.extra??e.title??'').trim();const title=e.type==='other'?extra||label:label+(extra&&extra.toLowerCase()!==label.toLowerCase()?' – '+extra:'');lines.push('BEGIN:VEVENT','UID:'+esc(e.id)+'@the-violets-backstage','DTSTAMP:'+stamp(now),'SUMMARY:'+esc(title),'STATUS:'+(e.tentative?'TENTATIVE':'CONFIRMED'));
 if(e.allDay||!validTime(e.start)){lines.push('DTSTART;VALUE=DATE:'+day(e.date),'DTEND;VALUE=DATE:'+day(next(endDate)))}else{lines.push('DTSTART;TZID=Europe/Berlin:'+day(e.date)+'T'+e.start.replace(':','')+'00');if(validTime(e.end)&&(endDate>e.date||e.end>e.start))lines.push('DTEND;TZID=Europe/Berlin:'+day(endDate)+'T'+e.end.replace(':','')+'00');else if(e.end==='24:00')lines.push('DTEND;TZID=Europe/Berlin:'+day(next(endDate))+'T000000');else lines.push('DURATION:PT2H')}
 if(e.location)lines.push('LOCATION:'+esc(e.location));if(e.openEnd)lines.push('DESCRIPTION:Open End (Endzeit als Orientierung)');lines.push('END:VEVENT')}
 lines.push('END:VCALENDAR');return lines.map(fold).join('\r\n')+'\r\n';
}
