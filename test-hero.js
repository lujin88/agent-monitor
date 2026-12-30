const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const {JSDOM}=require('jsdom');
const html=fs.readFileSync(__dirname+'/index.html','utf8'),doc=new JSDOM(html).window.document;
const $=id=>doc.getElementById(id);
const ctx=vm.createContext({$,el:(tag,cls,text)=>Object.assign(doc.createElement(tag),{textContent:text??''}),
 until:()=>'2h',renderUsage:d=>{ctx.shown=d},monthlyPrice:()=>'$9/mo'});
for(const name of ['usageFreshness','optimizationTip','renderHistory']){
 const i=html.indexOf('function '+name+'(');
 vm.runInContext(html.slice(i,html.indexOf('\nfunction ',i+1)),ctx);
}
assert(!doc.querySelector('.mast,#running-pill'));
for(const dialog of ['activity-dialog','review-dialog']){
 const close=$(dialog).querySelector('form[method=dialog] button[aria-label="Close"]');
 assert(close.querySelector('.ri-close-line'));
}
assert(doc.querySelector('.summary-band .spend #chat-status'));
assert(doc.querySelector('.summary-band .completed #today'));
assert(!doc.querySelector('.weeks,#previous-week,#current-week'));
assert.equal(doc.querySelectorAll('#main > section > .section-body').length,3);
const now=new Date(2027,0,5,12).getTime(),paid={cents:900,currency:'USD',renewal:'2027-01-08'};
const reading=(usedPercent,label='Weekly')=>({updatedAt:now,windows:[{label,usedPercent,resetsAt:now/1000+7200}]});
const d={now,usage:{claude:reading(100),antigravity:reading(0,'Claude/GPT · Weekly')},billing:{}};
assert.match(ctx.optimizationTip(d),/Add your monthly/);
d.billing.claude=paid;
assert.match(ctx.optimizationTip(d),/higher plan/);
d.billing.antigravity=paid;
assert.match(ctx.optimizationTip(d),/Claude\/GPT pool/);
d.usage.claude.updatedAt-=901000;
assert.match(ctx.optimizationTip(d),/downgrading.*Jan 8/);
d.usage.antigravity=reading(50);
assert.equal(ctx.optimizationTip(d),'');
d.usage.claude=reading(100);
d.usage.claude.windows[0].resetsAt=now/1000+50;
assert.equal(ctx.optimizationTip(d),'');
const server=fs.readFileSync(__dirname+'/server.js','utf8');
const c=vm.createContext({__dirname:'.',path:require('node:path'),recordMap:x=>x,loadJson:()=>({}),writeJson:(_,s)=>{c.saved=s},usageStatus:{},currentUsage:()=>d.usage});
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
assert.equal($('week-bars').children.length,7);
assert.match($('today').textContent,/2 today.*\+1/);

// The shared plan must not get a downgrade suggestion while Grok is heavily used.
const bundle={now,usage:{cursor:reading(4),grok:reading(85)},billing:{cursor:paid}};
assert.equal(ctx.optimizationTip(bundle),'');
bundle.usage.grok=reading(100);
assert.match(ctx.optimizationTip(bundle),/Cursor .*Grok Bot.*higher plan/);
