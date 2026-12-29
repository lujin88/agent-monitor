const assert=require('assert'),fs=require('fs'),vm=require('vm'),path=require('path');
const file=process.argv[2]||path.join(__dirname,'index.html'),html=fs.readFileSync(file,'utf8');
for(const match of html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g))new vm.Script(match[1]);
const extract=name=>{const start=html.indexOf('function '+name+'(');assert(start>=0);const end=html.indexOf('\nfunction ',start+1);return html.slice(start,end)};
const c={ago:ms=>Math.round(ms/60000)+' min ago',windowLabel:x=>x};vm.createContext(c);for(const name of ['usageSelection','usageProblem','usageFreshness','trackedSessions','sourceReport','hookLabel','readerLabel','connectionRows'])vm.runInContext(extract(name),c);
const now=Date.now(),fresh={updatedAt:now-30000,windows:[{label:'Weekly',usedPercent:4}]},old={...fresh,updatedAt:now-7*3600000};
assert.equal(c.usageFreshness({now},'claude',old),'cached');
assert.equal(c.usageFreshness({now,usageStatus:{cursor:'error'}},'cursor',fresh),'cached');
assert.equal(c.usageFreshness({now},'codex',fresh),'fresh');
assert.equal(c.usageFreshness({now},'grok',null),'missing');
// Render the actual card so a hidden secondary limit cannot pass a selection-only test.
const {JSDOM}=require('jsdom');
const doc=new JSDOM('<div id="usage"></div>').window.document;
Object.assign(c,{
 $:id=>doc.getElementById(id),mark:()=>doc.createElement('i'),
 el:(tag,cls,text)=>Object.assign(doc.createElement(tag),{className:cls||'',textContent:text??''}),
 until:t=>Math.round((t*1000-now)/60000)+'m'
});
for(const name of ['usageHeading','usageBar','multiUsage','providerUsage','renderUsage','claudeReset'])vm.runInContext(extract(name),c);
const reset=now/1000+3600;
const first={label:'Cursor models',usedPercent:75,resetsAt:reset};
const second={label:'Other models',usedPercent:100,resetsAt:reset};
c.renderUsage({now,usage:{codex:{...fresh,plan:'plus'},claude:{...fresh,plan:'max'},cursor:{updatedAt:now,windows:[first,second],cycleEnd:reset}}});
assert.deepEqual([...doc.querySelectorAll('.usage-label .window-status')].map(x=>x.textContent),['Max','Plus','Cycle ends '+new Date(reset*1000).toLocaleDateString('en-US',{month:'short',day:'numeric'})]);
c.renderUsage({now,usage:{grok:{...fresh,plan:'Test Tier',cursorPlan:'Test',trialEnd:reset},cursor:fresh}});
assert(doc.querySelectorAll('.usage-label')[4].textContent.includes('Test Tier · Trial ends'));
assert(doc.querySelectorAll('.usage-label')[3].textContent.includes('Test'));
c.renderUsage({now,usageStatus:{grok:'account_mismatch'},usage:{grok:{...fresh,plan:'Test Tier',cursorPlan:'Test'},codex:{...old,plan:'plus'},cursor:{updatedAt:now,windows:[first,second]}}});
assert(!doc.querySelector('.usage-label .window-status'),'no stale plan or billing date inferred from quota resets');
function cursorCard(windows,updatedAt=now,status='ok'){
 c.renderUsage({now,usage:{cursor:{updatedAt,windows}},usageStatus:{cursor:status}});
 return doc.querySelectorAll('.usage-item')[3];
}
const claudeWindows=['5 hours','Weekly Sonnet','Weekly'].map((label,i)=>({label,usedPercent:[23,100,86][i]}));
c.renderUsage({now,usage:{claude:{updatedAt:now,windows:claudeWindows}}});
assert.equal(doc.querySelector('.claude .usage-pct').textContent,'100%');
assert.equal(doc.querySelector('.claude .usage-window').textContent,'Sonnet');
assert(doc.querySelector('.claude .usage-summary .bar.high'));
assert.equal(doc.querySelectorAll('.claude .usage-details .bar').length,3);
assert.equal(doc.querySelector('.claude .usage-details').getAttribute('aria-hidden'),'true');
assert.equal(doc.querySelectorAll('.grok .bar').length,0);
for(const [short,weekly,expected] of [[100,23,100],[90,23,90],[89,23,23],[91,95,95],[92,92,92]]){
 const windows=[{label:'5 hours',usedPercent:short},{label:'Weekly',usedPercent:weekly}];
 c.renderUsage({now,usage:{claude:{updatedAt:now,windows}}});
 const summary=doc.querySelector('.claude .usage-summary');
 assert.equal(summary.getAttribute('aria-expanded'),'false');
 assert.equal(summary.querySelector('.usage-pct').textContent,expected+'%');
 assert.equal(summary.querySelector('.usage-window').textContent,expected===weekly?'wk':'5h');
 if(expected!==weekly)assert(summary.querySelector('.bar.high'));
}
assert.equal(cursorCard([second,first]).querySelector('.usage-pct').textContent,'100%');
assert.equal(cursorCard([first,{...second,usedPercent:89}]).querySelector('.usage-pct').textContent,'75%');
const dual=cursorCard([first,second]);
const bars=card=>[...card.querySelectorAll('.usage-details [role=progressbar]')];
const toggle=dual.querySelector('button');
assert.equal(toggle.getAttribute('aria-expanded'),'false');
assert.equal(toggle.querySelector('.usage-pct').textContent,'100%');
assert.equal(toggle.querySelector('.usage-window').textContent,'Other');
assert(toggle.querySelector('.bar.high'));
assert.deepEqual([...toggle.querySelectorAll('.windows span')].map(s=>s.textContent),['Cursor 75%','Other 100%']);
assert.equal(toggle.querySelector('.windows .hot').textContent,'Other 100%');
toggle.click();
assert.equal(dual.querySelector('.usage-details').getAttribute('aria-hidden'),'false');
assert.equal(cursorCard([first,second]).querySelector('button').getAttribute('aria-expanded'),'true');
toggle.focus();
const changed=cursorCard([{...first,usedPercent:77},second]).querySelector('button');
assert.equal(doc.activeElement,changed);
assert.equal(changed.getAttribute('aria-expanded'),'true');
changed.click();
assert.equal(changed.getAttribute('aria-expanded'),'false');
assert.deepEqual(bars(dual).map(b=>b.getAttribute('aria-valuenow')),['75','100']);
assert.deepEqual(bars(dual).map(b=>b.getAttribute('aria-label')),['Cursor: Cursor models usage','Cursor: Other models usage']);
assert.deepEqual(bars(dual).map(b=>b.className),['bar','bar high']);
assert.deepEqual([...dual.querySelectorAll('.window-reset')].map(n=>n.textContent.split(' · ')[0]),['Resets in 60m']);
const split=cursorCard([{...first,usedPercent:80},{...second,usedPercent:95,resetsAt:reset+3600}]);
assert.deepEqual(bars(split).map(b=>b.className),['bar warn','bar high']);
assert.deepEqual([...split.querySelectorAll('.window-reset')].map(n=>n.textContent.split(' · ')[0]),['Resets in 60m','Resets in 120m']);
const cached=cursorCard([first,second],now-960000);
assert(cached.textContent.includes('Cached · 16 min ago'));
assert(bars(cached).every(b=>b.classList.contains('old')));
assert(cursorCard([first,second],now,'error').textContent.includes('Refresh failed'));
const expired=cursorCard([{...first,resetsAt:reset-7200},{...second,resetsAt:null}]);
assert.deepEqual(bars(expired).map(b=>b.classList.contains('old')),[true,false]);
assert(expired.textContent.includes('Reset due')&&expired.textContent.includes('No reset time'));
for(const w of [first,second,{label:'Monthly',usedPercent:29}]){
 const single=cursorCard([w]);
 assert.equal(single.querySelectorAll('.usage-summary .bar').length,1);assert(single.querySelector('button'));
 assert(single.querySelector('.usage-window').title.includes(w.label));
 if(w===second)assert(single.textContent.includes('Other models'));
 assert(single.textContent.includes(w.usedPercent+'%'));
}
assert(cursorCard([]).textContent.includes('Usage unavailable'));
const rows=c.connectionRows({now,sessions:[],chatTracking:{status:'permission_required'},usage:{claude:old}},'denied',false);
assert(rows.find(r=>r[0]==='Claude Chat')[1].includes('Untracked'));assert(rows.find(r=>r[0]==='Claude Cowork')[1].includes('Untracked'));
assert(rows.find(r=>r[0]==='Claude usage')[1].includes('Cached'));
assert.equal(rows.find(r=>r[0]==='Cursor tasks')[1],'Hook config not checked · No report in current records','Without server evidence nothing is claimed');
// With server evidence: configured is separate from delivery; dismissed tasks do not erase the last report.
const since=new Date(2026,9,1).getTime(),ev={now,sessions:[],reports:{since,sources:{codex:{at:now-120000},'claude:notification':{at:now-60000}}},hookConfig:{codex:'configured',claude:'configured',cursor:'missing'},notificationReader:{present:true,status:'full_disk_access_required',mode:'watch',checkedAt:now-2000,openErrno:1}};
const evRows=c.connectionRows(ev,'granted',true);
assert.equal(evRows.find(r=>r[0]==='Codex tasks')[1],'Hooks configured · Last report 2 min ago');
assert.equal(evRows.find(r=>r[0]==='Cursor tasks')[1],'Hooks not found in config · No report since Oct 1');
assert.equal(evRows.find(r=>r[0]==='Claude Code tasks')[1],'Hooks configured · No report since Oct 1','A notification estimate is not a Claude Code report');
const note=evRows.find(r=>r[0]==='Claude notifications')[1];assert(note.startsWith('Estimated only · Database access denied (errno 1) · Last report 1 min ago'),note);
assert.equal(c.readerLabel({now,notificationReader:{present:false}}),'Reader not running');
assert.equal(c.readerLabel({now}),'Reader status not reported','An older server that sends no reader health is not described as a stopped reader');
assert.equal(c.readerLabel({now,notificationReader:{present:true,status:'ready',mode:'watch',checkedAt:now-600000}}),'Reader stopped · last check 10 min ago','A stale health file is not a live reader');
assert.equal(c.readerLabel({now,notificationReader:{present:true,status:'database_open_failed',mode:'watch',checkedAt:now,openError:'No such file or directory'}}),'Database could not be opened · No such file or directory');
assert(rows.find(r=>r[0]==='Browser alerts')[1].includes('denied'));
assert(c.connectionRows({now},'granted',false).find(r=>r[0]==='Browser alerts')[1].includes('Paused'));
console.log('Connection status tests passed: blocked chat access, unobserved events, stale/error usage, browser alerts, and Cursor dual and single limits.');

assert.equal(c.usageProblem({usageStatus:{claude:'auth_required'}},'claude'),'Sign in to Claude Code');
assert(c.connectionRows({now,usageStatus:{claude:'auth_required'},usage:{claude:old}},'denied',false).find(r=>r[0]==='Claude usage')[1].includes('Sign in'));

assert.equal(c.readerLabel({now,notificationReader:{present:true,status:'full_disk_access_required',mode:'watch',checkedAt:now}}),'Database unavailable · diagnostic update needed');

// Reader readiness must not be confused with notification delivery or task tracking.
const healthy={present:true,status:'ready',mode:'watch',checkedAt:now,observedSinceLaunch:0,completedSinceLaunch:0,waitingSinceLaunch:0,ignoredSinceLaunch:0};
assert.equal(c.readerLabel({now,notificationReader:healthy}),'Readable · 0 detected · 0 sent to Dashboard');
assert.equal(c.readerLabel({now,notificationReader:{...healthy,observedSinceLaunch:2,completedSinceLaunch:1,ignoredSinceLaunch:1}}),'Readable · 2 detected · 1 sent to Dashboard · 1 unrecognized');
assert.equal(c.readerLabel({now,notificationReader:{present:true,status:'ready',checkedAt:now}}),'Readable · notification counts unavailable');
