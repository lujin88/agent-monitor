const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const {JSDOM}=require('jsdom');
const server=fs.readFileSync(__dirname+'/server.js','utf8');
const now=Date.now(), ctx=vm.createContext({usage:{},Date});
vm.runInContext(server.slice(server.indexOf('function antigravityWindows('),server.indexOf('function codexWindows(')),ctx);
const bucket={window:'weekly',remaining_fraction:0.25,reset_time:new Date(now+60000).toISOString()};
const response={status:'SUCCESS',command:{name:'usage',data:{groups:[
 {name:'Gemini Models',buckets:[bucket,{...bucket,remaining_fraction:2},{...bucket,remaining_fraction:null},{...bucket,reset_time:'invalid'}]},
 {name:'Claude and GPT models',buckets:[{window:'5h',remaining_fraction:0}]}
]}}};
const windows=ctx.antigravityWindows(response,now);
assert.deepEqual(Array.from(windows,w=>[w.label,w.usedPercent]),[['Gemini · Weekly',75],['Claude/GPT · 5h',100]]);
assert.equal(ctx.antigravityWindows({...response,status:'ERROR'},now).length,0);
ctx.reading={windows,updatedAt:now};
vm.runInContext('agyReading=reading',ctx);
assert.equal(ctx.currentUsage(now+62000).antigravity.windows.length,1);
assert(!ctx.currentUsage(now+901000).antigravity);
const html=fs.readFileSync(__dirname+'/index.html','utf8'),doc=new JSDOM(html).window.document;
Object.assign(ctx,{$:id=>doc.getElementById(id),mark:()=>doc.createElement('i'),english:x=>x,ago:()=>'',until:()=>'1m',
 el:(tag,cls,text)=>Object.assign(doc.createElement(tag),{className:cls||'',textContent:text??''})});
vm.runInContext(html.slice(html.indexOf('function windowLabel('),html.indexOf('\nlet latest')),ctx);
for(const [elapsed,count] of [[0,2],[62000,1],[901000,0]]){
 ctx.renderUsage({now:now+elapsed,usage:{antigravity:ctx.reading}});
 assert.equal(doc.querySelectorAll('.antigravity .usage-summary .bar').length,Math.min(1,count));
 assert.equal(doc.querySelectorAll('.antigravity .usage-details .bar').length,count>1?count:0);
 if(count===2){
  assert.equal(doc.querySelector('.antigravity .usage-pct').textContent,'100%');
  assert.equal(doc.querySelector('.antigravity .usage-window').textContent,'Claude/GPT 5h');
  doc.querySelector('.antigravity button').click();
  ctx.renderUsage({now,usage:{}});
  assert(!doc.querySelector('.antigravity .bar'));
  ctx.renderUsage({now,usage:{antigravity:ctx.reading}});
  assert.equal(doc.querySelector('.antigravity button').getAttribute('aria-expanded'),'true');
 }
}
console.log('Antigravity CLI groups, remaining fractions, invalid readings, reset and freshness passed.');
