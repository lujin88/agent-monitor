const fs=require('fs'),vm=require('vm'),assert=require('assert'),path=require('path');
const source=fs.readFileSync(process.argv[2]||path.join(__dirname,'server.js'),'utf8');
const start=source.indexOf('function applyEvent(e)'),end=source.indexOf('\nconst server =',start);
let completed=0;
const notices=[],context={recordHistory(now,done){if(done)completed++},sessions:{},clip:(x,n)=>String(x).slice(0,n),requestsFor:()=>[],resolvePending(){},STATUSES:['running','done','needs_action','unobserved'],save(){},notifyAttention:(source,approval)=>notices.push({source,approval})};
vm.createContext(context);vm.runInContext(source.slice(start,end),context);
const event=status=>context.applyEvent({source:'claude',session:'normal-question',status});
event('running');assert.equal(notices.length,0);event('needs_action');assert.equal(notices.length,1,'An ordinary attention request must trigger a native notification');assert.equal(notices[0].approval,false);
event('needs_action');assert.equal(notices.length,1,'Repeated status should not spam');event('resume');event('needs_action');assert.equal(notices.length,2,'A new waiting episode must notify again');event('done');assert.equal(notices.length,2);
event('done');assert.equal(completed,1,'Duplicate done reports count once');
event('running');event('done');assert.equal(completed,2,'A second task in the same session counts again');
for(const event of ['SessionEnd','Interrupt','StopFailure'])
 context.applyEvent({source:'claude',session:event,status:'done',event});
assert.equal(completed,2,'Closing, interrupting or failing is not a completion');
// macOS notifications play a sound: silent unless explicitly turned on.
const from=source.indexOf('function notifyAttention('),notify=source.slice(from,source.indexOf('\n}',from)+2);
for(const [value,expected] of [[undefined,0],['off',0],['',0],['on',1]]){let sent=0;const c={process:{platform:'darwin',env:{MONITOR_NOTIFICATIONS:value}},notificationStatus:{},WAIT_SEC:60,execFile:()=>sent++};vm.createContext(c);vm.runInContext(notify+";notifyAttention('claude')",c);assert.equal(sent,expected,'MONITOR_NOTIFICATIONS='+value)}
console.log('Attention notification tests passed: new request, deduplication, resumed request, completion, and off by default.');
