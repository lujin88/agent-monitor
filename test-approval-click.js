const {JSDOM}=(()=>{for(const p of [process.env.JSDOM_PATH,'jsdom'])if(p)try{return require(p)}catch(_){}throw Error('jsdom not found: npm install jsdom, or set JSDOM_PATH')})(),fs=require('fs'),assert=require('assert');
const html=fs.readFileSync(process.argv[2]||require('path').join(__dirname,'index.html'),'utf8');
function extract(name){const start=html.indexOf((name==='decide'?'async ':'')+'function '+name+'(');let end=html.indexOf('\nfunction ',start+1);return html.slice(start,end)}
function fixture(api){const dom=new JSDOM('<body></body>',{runScripts:'outside-only'}),w=dom.window;w.offset=0;w.hold=false;w.api=api;w.poll=()=>{};w.notice=message=>w.lastNotice=message;w.mark=()=>w.document.createElement('span');w.agentName=()=> 'Codex';w.taskTitle=s=>s.title||'Approval click test';w.taskDetail=s=>s.message||'Review this synthetic request.';w.updateCountdowns=()=>{};w.el=(tag,cls,text)=>{const e=w.document.createElement(tag);if(cls)e.className=cls;if(text)e.textContent=text;return e};w.HTMLDialogElement.prototype.showModal=function(){this.open=true};w.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new w.Event('close'))};w.eval('var approvalsInFlight=new Set()');if(html.includes('function holdBtn('))w.eval(extract('holdBtn'));w.eval(extract('decide'));w.eval(extract('reviewApproval'));w.reviewApproval({source:'codex',approval:{aid:'synthetic-aid',tool:'Test only',command:'No command is executed.',expiresAt:Date.now()+60000}});return w}
{
 const w=fixture(()=>assert.fail('A changed command cannot be submitted'));
 w.eval(extract('syncApprovalDialog').split('\n}')[0]+'\n}');
 const dialog=w.document.querySelector('.approval-dialog');
 const approval={aid:'synthetic-aid',tool:'Test only',command:'No command is executed.',expiresAt:Date.now()+60000};
 const request={source:'codex',title:'更新后的标题',message:'Agent says (unverified): 更新说明',approval};
 w.syncApprovalDialog([request]);
 assert.equal(dialog.querySelector('h2').textContent,request.title);
 assert.equal(dialog.querySelector('.approval-description').textContent,request.message);
 assert.match(dialog.querySelector('.approval-result').textContent,/Request updated/);
 assert(!dialog.querySelector('[data-decision]').disabled);
 w.syncApprovalDialog([{...request,approval:{...approval,command:'Different command'}}]);
 assert.equal(dialog.querySelector('pre').textContent,'Different command');
 assert([...dialog.querySelectorAll('[data-decision]')].every(b=>b.disabled));
 assert.match(dialog.querySelector('.approval-result').textContent,/reopen/);
 w.close();
}
const tick=()=>new Promise(r=>setTimeout(r,0));
(async()=>{let calls=0,reply;const w=fixture((route,body)=>{calls++;assert.equal(route,'/decide');assert.equal(body.aid,'synthetic-aid');assert.equal(body.decision,'allow');return new Promise(r=>reply=r)});const b=w.document.querySelector('[data-decision="allow"]');b.click();assert.equal(calls,1,'A normal click must submit approval');b.click();assert.equal(calls,1,'Repeated clicks cannot duplicate the decision');assert(b.disabled);assert(w.document.querySelector('.approval-result').textContent.includes('Sending'));
reply({ok:true,json:async()=>({ok:true,delivery:'confirmed'})});await tick();assert(!w.document.querySelector('.approval-dialog'));assert(w.lastNotice.includes('Approved'));assert(w.lastNotice.includes('hook confirmed it received'));w.close();
// Sent but not acknowledged (legacy hook, missing or late receipt): never labelled confirmed, never resent.
for(const delivery of [undefined,'unsupported','unconfirmed']){let n=0;const u=fixture(async()=>{n++;return{ok:true,json:async()=>({ok:!delivery,delivery})}});u.notice=(message,error)=>{u.lastNotice=message;u.lastError=error};u.document.querySelector('[data-decision="allow"]').click();await tick();await tick();assert.equal(n,1);assert(!u.document.querySelector('.approval-dialog'),'No second chance to send the same approval');assert(u.lastNotice.includes('receipt not confirmed'),String(delivery));assert(!u.lastNotice.includes('hook confirmed'));assert(!u.lastNotice.includes('Approved'));assert.equal(u.lastError,true,'Unconfirmed receipt is shown as a warning');u.close()}
const expired=fixture(async()=>({ok:false,status:410}));expired.document.querySelector('[data-decision="allow"]').click();await tick();assert(expired.document.querySelector('.approval-result').textContent.includes('expired'));assert([...expired.document.querySelectorAll('[data-decision]')].every(b=>b.disabled));expired.close();
const failed=fixture(async()=>{throw Error('network')});failed.document.querySelector('[data-decision="allow"]').click();await tick();assert(failed.document.querySelector('.approval-result').textContent.includes('No confirmation'));assert(!failed.document.querySelector('[data-decision="allow"]').disabled);failed.close();
// Regression: reopening while a request is pending must recover after a network failure.
let failPending;const reopened=fixture(()=>new Promise((resolve,reject)=>{failPending=reject}));
reopened.document.querySelector('[data-decision="allow"]').click();
reopened.document.querySelector('.approval-dialog').close();
reopened.reviewApproval({source:'codex',approval:{aid:'synthetic-aid',tool:'Test only',command:'No command is executed.',expiresAt:Date.now()+60000}});
assert(reopened.document.querySelector('[data-decision="allow"]').disabled);
failPending(new Error('Synthetic network failure'));await tick();
assert(!reopened.document.querySelector('[data-decision="allow"]').disabled,'Reopened dialog must recover after a failed pending request');
assert(reopened.document.querySelector('.approval-result').textContent.includes('No confirmation'));reopened.close();
let completePending;const reopenedOK=fixture(()=>new Promise(resolve=>{completePending=resolve}));
reopenedOK.document.querySelector('[data-decision="allow"]').click();reopenedOK.document.querySelector('.approval-dialog').close();
reopenedOK.reviewApproval({source:'codex',approval:{aid:'synthetic-aid',tool:'Test only',expiresAt:Date.now()+60000}});
completePending({ok:true,json:async()=>({ok:true,delivery:'confirmed'})});await tick();assert(!reopenedOK.document.querySelector('.approval-dialog'),'Reopened dialog closes on confirmed success');reopenedOK.close();
console.log('Approval click tests passed: single click, duplicate prevention, sending state, confirmed receipt, unconfirmed receipt warning, visible expiry and network failure.');})().catch(e=>{console.error(e);process.exitCode=1});
