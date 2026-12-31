const assert=require('assert'),fs=require('fs'),vm=require('vm');
const {JSDOM}=(()=>{for(const p of [process.env.JSDOM_PATH,'jsdom'])if(p)try{return require(p)}catch(_){}throw Error('jsdom not found: npm install jsdom, or set JSDOM_PATH')})();
const html=fs.readFileSync(process.argv[2]||__dirname+'/index.html','utf8');
for(const m of html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g))new vm.Script(m[1]);
const dom=new JSDOM('<div id="running-list"></div><div id="pulse"></div>'),w=dom.window;
const box=w.document.getElementById('running-list');Object.defineProperties(box,{clientHeight:{value:216,configurable:true},clientWidth:{value:1200,configurable:true}});
w.HTMLElement.prototype.getBoundingClientRect=function(){return {height:this.classList.contains('live-group-head')?44:this.classList.contains('live-row')?60:0}};
const c={offlineReason:"",document:w.document,Map,JSON,Math,Date,console,groups:a=>Object.values(a.reduce((o,s)=>{(o[s.source]??={source:s.source,items:[]}).items.push(s);return o},{})),agentName:s=>s.source,taskTitle:s=>s.title,textOr:(s,f)=>s||f,ago:n=>Math.floor(n/60000)+'m ago',panelCache:{},$:id=>w.document.getElementById(id)};
c.el=(t,cls,text)=>{const e=w.document.createElement(t);if(cls)e.className=cls;if(text)e.textContent=text;return e};c.mark=s=>c.el('div','mark',s);vm.createContext(c);
function load(name){const start=html.indexOf('function '+name+'(');assert(start>=0,'Missing '+name);let end=html.indexOf('\nfunction ',start+1);if(end<0)end=html.length;vm.runInContext(html.slice(start,end),c)}
['activityCopy','isQuietTask','liveGroups','liveRow','drawRun','partition','renderRun'].forEach(load);
const now=Date.now(),tasks=Array.from({length:20},(_,i)=>({id:'codex:'+i,source:'codex',title:'Task '+i,startedAt:now-i,updatedAt:now,status:i===5?'unobserved':'running'}));
c.renderRun(tasks,now);assert.equal(box.querySelectorAll('.live-group').length,1);assert.equal(box.querySelectorAll('.live-count')[0].textContent,'20 tasks');assert(!box.querySelector('[role="button"]'));assert(!box.querySelector('.run-card'));assert(!box.querySelector('.task-dialog'));
assert.deepEqual([...box.querySelectorAll('.live-row')].map(r=>r.dataset.taskId),tasks.map(t=>t.id));
assert(!box.querySelector('.live-pager'));
const original=box.firstChild;c.renderRun(tasks.map(s=>({...s,updatedAt:now+1000})),now+1000);assert.equal(box.firstChild,original,'Heartbeat must not replace the focused group');
c.renderRun(tasks.slice(0,2),now);assert.equal(box.querySelectorAll('.live-row').length,2);assert(!box.querySelector('.live-pager'),'No pagination for two visible tasks');
const long='A complete title that must remain available directly in the list without another detail dialog '.repeat(2);
c.renderRun([{...tasks[0],title:long},{...tasks[1],source:'claude',status:'unobserved'},{...tasks[2],source:'cursor'}],now);
assert.equal(box.querySelectorAll('.live-group').length,3);assert.equal(box.querySelector('.live-title').textContent,long);assert(box.textContent.includes('Status unknown'));
// Each session keeps its own title, project, elapsed time and live state.
const multi=['codex','claude','cursor'].flatMap((source,i)=>Array.from({length:[2,3,1][i]},(_,j)=>({
 ...tasks[j],source,id:source+':'+j,title:source+' task '+j,project:'Workspace '+j,startedAt:now-(j+1)*60000,
 progress:j===1?{source:'local-events',completedActions:4,lastActivity:'Files updated'}:undefined
})));
for(const width of [1440,1024,768,390]){
 Object.defineProperty(box,'clientWidth',{value:width,configurable:true});
 c.renderRun(multi,now);
 assert.equal(box.querySelectorAll('.live-row').length,multi.length);
 for(const task of multi){
  const row=box.querySelector('[data-source="'+task.source+'"] [data-task-id="'+task.id+'"]');
  assert.equal(row.querySelector('.live-title').textContent,task.title);
  assert.equal(row.querySelector('.live-progress-copy').textContent,task.project+(task.progress?' · 4 actions completed · Files updated':''));
  assert.equal(row.querySelector('.live-meta').textContent,(now-task.startedAt)/60000+'m');
  assert.equal(row.querySelector('.live-status').textContent,'Running');
  assert(row.querySelector('.live-status .dot[role=progressbar]'));
 }
 assert(!box.querySelector('.live-track,.live-pager'));
}
const solo={...tasks[0],workspace:'Dashboard',detail:'Checking tablet layout',startedAt:now-59000};
c.renderRun([solo],now);
assert(box.textContent.includes('Dashboard · Checking tablet layout'));
c.renderRun([{...solo,detail:'Testing approval flow',updatedAt:now+2000}],now+2000);
assert(box.textContent.includes('Dashboard · Testing approval flow'));
assert.equal(box.querySelector('.live-meta').textContent,'1m');
for(const width of [1120,1200,1440,1760])for(const height of [180,216,300]){Object.defineProperty(box,'clientWidth',{value:width,configurable:true});Object.defineProperty(box,'clientHeight',{value:height,configurable:true});c.renderRun(multi,now);assert.equal(box.querySelectorAll('.live-group').length,3,width+' by '+height+' panel shows three agents');}
c.renderRun([],now);assert.equal(box.childElementCount,0,'An empty activity panel must stay blank');
assert.equal(box.querySelectorAll('dialog').length,0);
c.renderRun([{...tasks[0],progress:{source:'local-events',startedAt:now-60000,completedActions:4,lastActivity:'Files updated'}}],now);
assert(box.textContent.includes('4 actions completed · Files updated'));
assert(box.querySelector('[role=progressbar]'));assert(!box.querySelector('[aria-valuenow]'),'Do not invent a percentage');
assert(!html.includes('width:100vw'));assert(!/el\([^)]*'empty'/.test(html),'Empty panels stay blank: no boxed empty-state element');
assert(!html.includes('function showTask('),'Remove duplicate task detail modal');
console.log('Grouped activity checks passed: 20 tasks reachable, one header per agent, full text, unknown state, stable updates, simultaneous tasks, per-task context and elapsed times, empty state; scripts parse.');

// Match the actual lost-observation path: explain the reason, never show fake progress.
const chat={id:'claude:chat-lost',source:'claude',title:'Chat',taskKind:'chat',stateSource:'chat-observer',status:'unobserved',message:'Chat is not visible · status unavailable',updatedAt:now-600000,startedAt:now-1200000};
c.renderRun([chat],now);
assert(box.textContent.includes('Open this chat in claude to resume tracking'));
assert(!box.querySelector('[role=progressbar]'),'An unobserved chat has no progress');
assert(box.textContent.includes('Last observed'));
let dismissed;c.dismiss=id=>dismissed=id;
box.querySelector('[aria-label="Dismiss untracked task Chat"]').click();assert.equal(dismissed,chat.id);
assert.equal(c.activityCopy({...chat,message:'Mac locked · status unavailable'}),'Unlock your Mac to resume tracking');
assert.equal(c.activityCopy({...chat,message:'Enable chat tracking on your Mac'}),'Enable ChatObserver in Accessibility');
c.renderRun([{...chat,status:'running',message:''}],now);
assert(box.textContent.includes('Responding · live chat'));
assert(box.querySelector('[role=progressbar]'));
assert(!box.querySelector('[aria-label^="Dismiss untracked"]'));
assert(!box.textContent.includes('unavailable'));
console.log('Chat activity copy and recovery controls passed.');

const fourSources=['codex','claude','cursor','grok'].map((source,i)=>({...tasks[i],source,id:source+':layout'}));
for(const width of [1760,1440,1200,1120,800,350]){
 Object.defineProperty(box,'clientWidth',{value:width,configurable:true});
 c.renderRun(fourSources,now);
 assert.equal(box.querySelectorAll('.live-group').length,4);
 assert.equal(box.querySelectorAll('.live-row').length,4);
}

// Keep the interactive lists inside their respective panels and the rail independent.
const dashboard=new JSDOM(html).window.document;
const main=dashboard.querySelector('.shell > main');
assert(dashboard.querySelector('#activity-dialog #running-list'));
assert(main.querySelector(':scope > .need #need-list'));
assert(dashboard.querySelector('#review-dialog .ready #ready-list'));
assert(main.querySelector(':scope > .left > .usage-section #usage'));
assert.equal(dashboard.querySelector('.shell > .rule'),null);
for(const selector of ['.running','.need','.completed','.usage-section']){
 const section=main.querySelector(selector);
 const heading=section.querySelector(':scope > :is(.section-head,.running-head)');
 assert.equal(section.querySelectorAll(':scope > .section-body').length,1);
 const body=section.querySelector(':scope > .section-body');
 assert.equal(section.querySelectorAll('h2').length,1);
 assert(heading.contains(section.querySelector('h2')),'Title outside '+selector);
 assert(heading.compareDocumentPosition(body)&dashboard.defaultView.Node.DOCUMENT_POSITION_FOLLOWING);
 if(selector==='.need')assert(heading.querySelector('.badge'));
}

// Model WebKit clearing the scroll offset while the old rows are detached.
const replace=box.replaceChildren.bind(box);
box.replaceChildren=(...cards)=>{replace(...cards);box.scrollTop=0};
Object.defineProperty(box,'scrollHeight',{get:()=>box.querySelectorAll('.live-row').length*60});
const refresh=rows=>c.drawRun(c.liveGroups(rows,now),now);
refresh(tasks);
box.scrollTop=480;
refresh(tasks.map(t=>({...t,project:'Updated workspace'})));
assert.equal(box.scrollTop,480,'A live update keeps the reader at the same offset');
refresh(tasks.slice(0,7));
assert.equal(box.scrollTop,420-box.clientHeight,'Shorter lists clamp at their new bottom');
refresh([]);
assert.equal(box.scrollTop,0,'Empty lists return to the top');

// Narrow screens scroll the body while the live list expands to its content.
refresh(tasks);
const page=w.document.body;
const rebuild=box.replaceChildren.bind(box);
box.replaceChildren=(...cards)=>{rebuild(...cards);page.scrollTop=0};
page.scrollTop=344;
refresh(tasks.map(t=>({...t,project:'Portrait update'})));
assert.equal(page.scrollTop,344,'A live update must not jump the portrait page to the top');
assert.equal(box.scrollTop,0,'The expanded list has no independent offset');

// The compact card follows the latest running task, including progress-only changes.
const pulse=c.$('pulse'),current={...tasks[0],project:'dashboard',startedAt:now-600000};
const older={...tasks[1],updatedAt:now-30000};
c.renderRun([older,current],now);
assert.equal(pulse.querySelector('.agent-title').textContent,current.title);
assert.equal(pulse.querySelector('.agent-time').textContent,'10m');
assert.match(pulse.textContent,/2 tasks/);
const changed={...current,title:'Verify charts',progress:{startedAt:now-60000,completedActions:2,lastActivity:'Testing'}};
c.renderRun([older,changed],now);
assert.equal(pulse.querySelector('.agent-title').textContent,changed.title);
assert.equal(pulse.querySelector('.agent-detail').textContent,'dashboard · 2 actions completed · Testing');
changed.progress.completedActions=3;
c.renderRun([older,changed],now+60000);
assert.equal(pulse.querySelector('.agent-time').textContent,'2m');
assert.match(pulse.textContent,/3 actions completed/);
c.renderRun([{...current,title:'',startedAt:null},{...older,source:'claude',updatedAt:now-720000}],now);
assert.equal(pulse.querySelector('strong').textContent,'1 agent working');
assert.equal(pulse.querySelector('.agent-title').textContent,'dashboard · Working…');
assert(!pulse.querySelector('.agent-row').querySelector('.agent-time,.agent-detail'));
assert.match(pulse.textContent,/Active 12m ago/);
// Exactly 10 minutes is still working; one millisecond more is quiet.
for(const [age,label] of [[600000,'1 agent working'],[600001,'0 agents working']]){
 c.renderRun([{...current,updatedAt:now-age}],now);
 assert.equal(pulse.querySelector('strong').textContent,label,'Quiet boundary at '+age);
}
c.renderRun([],now);
assert.equal(pulse.textContent,'0 agents working');
