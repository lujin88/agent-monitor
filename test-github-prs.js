// Pull requests waiting on you: no real gh call, account or repository.
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const {JSDOM}=require('jsdom');
const {createReader}=require('./github-prs');
const node=(number,extra={})=>({number,title:'Demo '+number,url:'https://github.com/example/demo/pull/'+number,repository:{name:'demo'},...extra});
const reply=(nodes,issueCount=nodes.length)=>({stdout:JSON.stringify({data:{search:{issueCount,nodes}}})});
const fail=(props)=>Object.assign(Error('gh failed'),props);

(async()=>{
 let now=1000,calls=0,next=()=>reply([node(1),node(2)],41);
 const read=createReader(async(cmd,args,options)=>{
  calls++;
  assert.equal(cmd,'gh');
  assert.deepEqual(args.slice(0,3),['api','graphql','-f']);
  assert.match(args[3],/is:pr is:open draft:false/);
  assert(!/token|mutation/i.test(args.join(' ')),'read-only, and gh keeps the login');
  assert.equal(options.env.GH_PROMPT_DISABLED,'1');
  assert(options.timeout<=8000);
  return next();
 },()=>now);
 assert.equal(calls,0,'Nothing runs until a dashboard asks');
 const [a,b]=await Promise.all([read(),read()]);
 assert.equal(calls,1,'Dashboards share one request');
 assert.equal(a,b);
 assert.deepEqual([a.status,a.total,a.items.length],['ok',41,2]);
 now+=299000;await read();assert.equal(calls,1,'Cached for five minutes');
 now+=2000;next=()=>{throw fail({code:1,stderr:'dial tcp: secret-host unreachable'})};
 const offline=await read();
 assert.deepEqual([offline.status,offline.items.length,offline.updatedAt],['unavailable',2,1000],'Offline keeps the last list and its time');
 assert(!JSON.stringify(offline).includes('secret'),'gh error text stays on the Mac');
 await read();assert.equal(calls,2,'No retry within a minute');
 for(const err of [{code:4},{code:1,stderr:'HTTP 401: Bad credentials'}]){
  now+=61000;next=()=>{throw fail(err)};
  assert.deepEqual(await read(),{status:'signed_out',total:0,items:[]},'Signed out drops the list');
 }
 now+=61000;next=()=>{throw fail({code:'ENOENT'})};
 assert.equal((await read()).status,'missing');
 now+=61000;next=()=>({stdout:'not json'});
 assert.deepEqual(await read(),{status:'unavailable',total:0,items:[]});
 now+=61000;next=()=>reply([node(1,{url:'javascript:alert(1)'}),node(2,{url:'https://github.com.evil.test/a/b/pull/2'}),null,node(3)],3);
 assert.deepEqual((await read()).items.map(x=>x.number),[3],'Only github.com pull request links');
 process.env.MONITOR_GITHUB='off';
 const before=calls;now+=9e5;
 assert.equal((await read()).status,'disabled');assert.equal(calls,before);
 delete process.env.MONITOR_GITHUB;

 const html=fs.readFileSync(__dirname+'/index.html','utf8'),doc=new JSDOM(html).window.document;
 const $=id=>doc.getElementById(id);
 const ctx=vm.createContext({$,Date,offset:0,ago:ms=>Math.round(ms/60000)+'m ago',textOr:(t,f)=>String(t??'').trim()||f,
  el:(tag,cls,text)=>Object.assign(doc.createElement(tag),{className:cls||'',textContent:text??''})});
 vm.runInContext(html.slice(html.indexOf('function renderPulls('),html.indexOf('function watchPulls(')),ctx);
 const items=[{number:1,title:'<img src=x onerror=1>',repo:'demo',url:node(1).url},{number:2,title:'bad',repo:'demo',url:'javascript:alert(1)'}];
 ctx.renderPulls({status:'ok',items,total:41});
 assert.equal($('pr-list').children.length,1);
 assert.equal($('pr-list').querySelector('img'),null,'Titles are text');
 const link=$('pr-list').querySelector('a');
 assert.deepEqual([link.href,link.target,link.rel],[node(1).url,'_blank','noopener noreferrer']);
 assert.equal($('pr-all').textContent,'All 41');assert($('pr-note').hidden);
 ctx.renderPulls({status:'unavailable',items,total:41,updatedAt:Date.now()-720000});
 assert.equal($('pr-list').querySelector('a'),link,'An unchanged list keeps its links and focus');
 assert.equal($('pr-note').textContent,'GitHub unavailable · checked 12m ago');
 for(const [status,text] of [['signed_out',/gh auth login/],['missing',/GitHub CLI/],['unavailable',/Retrying/],['key',/Not signed in/]]){
  ctx.renderPulls({status,items:[]});
  assert.match($('pr-note').textContent,text);assert(!$('pr-note').hidden&&$('pr-all').hidden);
  assert.equal($('pr-list').children.length,0);
 }
 assert(!$('waiting').hidden);
 ctx.renderPulls({status:'ok',items:[],total:0});assert($('waiting').hidden,'Nothing to merge takes no space');
 ctx.renderPulls({status:'ok',items,total:41});assert(!$('waiting').hidden,'A new pull request brings the panel back');
 ctx.renderPulls({status:'disabled',items:[]});assert($('waiting').hidden);
 console.log('Pull request checks passed: on demand, shared cache, offline, signed out, safe links and copy.');
})().catch(err=>{console.error(err);process.exitCode=1});
