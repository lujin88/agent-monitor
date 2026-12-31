const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const {JSDOM}=require('jsdom');
const html=fs.readFileSync(__dirname+'/index.html','utf8'),doc=new JSDOM(html).window.document;
const $=id=>doc.getElementById(id);
const ctx=vm.createContext({$,el:(tag,cls,text)=>Object.assign(doc.createElement(tag),{textContent:text??''}),
 until:()=>'2h',renderUsage:d=>{ctx.shown=d},monthlyPrice:()=>'$9/mo',N:{claude:'Claude',codex:'Codex'},textOr:(a,b)=>a||b});
for(const name of ['usageFreshness','optimizationTip','renderHistory','renderWeek']){
 const i=html.indexOf('function '+name+'(');
 vm.runInContext(html.slice(i,html.indexOf('\nfunction ',i+1)),ctx);
}
assert(!doc.querySelector('.mast,#running-pill'));
for(const dialog of ['activity-dialog','review-dialog']){
 const close=$(dialog).querySelector('form[method=dialog] button[aria-label="Close"]');
 assert(close.querySelector('.ri-close-line'));
}
assert(doc.querySelector('#main > #chat-status:first-child'));
assert(doc.querySelector('.completed .spend #edit-cost'));
assert(!/week-bars|All caught up|higher plan|Waiting on you/.test(html));
assert(!doc.querySelector('.weeks,#previous-week,#current-week'));
assert.equal(doc.querySelectorAll('#main section > .section-body').length,6);
const now=new Date(2027,0,5,12).getTime(),paid={cents:900,currency:'USD',renewal:'2027-01-08'};
const reading=(usedPercent,label='Weekly')=>({updatedAt:now,windows:[{label,usedPercent,resetsAt:now/1000+7200}]});
const d={now,usage:{claude:reading(100),antigravity:reading(0,'Claude/GPT · Weekly')},billing:{}};
assert.equal(ctx.optimizationTip(d),'');
d.billing.claude=paid;
assert.equal(ctx.optimizationTip(d),'','a full bar needs no sentence');
d.billing.antigravity=paid;
assert.match(ctx.optimizationTip(d),/Antigravity.*downgrading.*Jan 8/);
d.usage.claude.updatedAt-=901000;
assert.match(ctx.optimizationTip(d),/downgrading.*Jan 8/);
d.usage.antigravity=reading(50);
assert.equal(ctx.optimizationTip(d),'');
d.usage.claude=reading(100);
d.usage.claude.windows[0].resetsAt=now/1000+50;
assert.equal(ctx.optimizationTip(d),'');
const server=fs.readFileSync(__dirname+'/server.js','utf8');
const c=vm.createContext({__dirname:'.',isRecord:x=>!!x&&typeof x==='object'&&!Array.isArray(x),path:require('node:path'),recordMap:x=>x,loadJson:()=>({}),writeJson:(_,s)=>{c.saved=s},usageStatus:{},currentUsage:()=>d.usage});
vm.runInContext(server.slice(server.indexOf('const HISTORY_FILE'),server.indexOf('function antigravityWindows')),c);
const later=new Date(2027,0,12,12).getTime();
assert.equal(c.dashboardHistory(now).lastWeek,null);
c.recordHistory(now);
c.recordHistory(now,true);
c.recordHistory(later,true);
c.recordHistory(later,true);
d.history=c.dashboardHistory(later);
assert.equal(d.history.lastWeek.date,'2027-01-05');
assert.equal(d.history.days[0].count,1);
assert.equal(d.history.days[1].count,null);
assert.equal(JSON.parse(c.saved)['2027-01-12'].completed,2);
ctx.renderHistory(d);
assert.equal(ctx.shown,d);
assert(!$('usage').hidden);
assert.equal($('today').querySelector('strong').textContent,'2');
assert($('week').hidden,'No split by agent: the module is hidden');

// Counts by agent start with this version. Earlier tasks in the week are not guessed.
// 2027-01-12 is a Tuesday; the week starts on Monday the 11th.
c.recordHistory(new Date(2027,0,10,12).getTime(),true,'cursor');
for(const src of ['claude','claude','codex'])c.recordHistory(later+86400000,true,src);
const split=c.dashboardHistory(later+86400000).week;
assert.deepEqual({...split.sources},{claude:2,codex:1},'last Sunday is not in this week');
assert.equal(split.since,'2027-01-13');
ctx.renderHistory({...d,history:{days:[],week:split}});
assert(!$('week').hidden);
assert.deepEqual([...$('week-legend').children].map(n=>n.textContent),['Claude 67% · 2','Codex 33% · 1']);
assert.equal($('week-bar').children.length,2);
assert.equal($('week-total').textContent,'3 tasks completed');
assert.equal($('week-note').textContent,'Counted since Wednesday.');
const full=c.dashboardHistory(new Date(2027,0,20,12).getTime()).week;
assert.deepEqual({...full.sources},{});
c.recordHistory(new Date(2027,0,20,12).getTime(),true,'<b>x</b>');
const next=c.dashboardHistory(new Date(2027,0,20,12).getTime()).week;
assert.equal(next.since,null,'A fully counted week needs no note');
ctx.renderWeek(next);
assert.equal($('week-legend').querySelector('b').textContent,'<b>x</b>','Names are text');
assert($('week-note').hidden);
// Agent names are free text. A name from Object.prototype is only a name.
const third=new Date(2027,0,27,12).getTime();
for(const src of ['__proto__','constructor','__proto__'])c.recordHistory(third,true,src);
c.recordHistory(third,true,'claude');
const odd=JSON.parse(JSON.stringify(c.dashboardHistory(third).week));
assert.deepEqual(Object.entries(odd.sources).sort(),[['__proto__',2],['claude',1],['constructor',1]].sort());
assert.equal({}.polluted,undefined);
ctx.renderWeek(odd);
assert.deepEqual([...$('week-legend').children].map(n=>n.textContent),['__proto__ 50% · 2','Claude 25% · 1','constructor 25% · 1']);
ctx.renderWeek(undefined);
assert($('week').hidden);

// The shared plan must not get a downgrade suggestion while Grok is heavily used.
const bundle={now,usage:{cursor:reading(4),grok:reading(85)},billing:{cursor:paid}};
assert.equal(ctx.optimizationTip(bundle),'');
bundle.usage.grok=reading(100);
assert.equal(ctx.optimizationTip(bundle),'');
