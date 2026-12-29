const assert=require('assert/strict');
const {claudeWindows,credentialToken,createClaudePoller,readClaudeUsage}=require('./claude-usage');
(async()=>{
 const windows=claudeWindows({five_hour:{utilization:18,resets_at:'2026-10-01T14:00:00Z'},seven_day:{utilization:64,resets_at:null}});
 assert.deepEqual(windows.map(w=>w.usedPercent),[18,64]);assert.equal(windows[0].resetsAt,1790863200);
 assert.deepEqual(claudeWindows({five_hour:{utilization:null},seven_day:{utilization:'9'}}),[]);
 assert.equal(claudeWindows({five_hour:{utilization:0}})[0].usedPercent,0);
 assert.deepEqual(claudeWindows({five_hour:{utilization:104},seven_day:{utilization:60}}).map(w=>[w.label,w.usedPercent]),[['5 hours',100],['Weekly',60]],'over-100% utilization is clamped to 100 instead of dropped');
 assert.deepEqual(claudeWindows({five_hour:{utilization:-1},seven_day:{utilization:Infinity}}),[],'negative and non-finite values are dropped');
 // Every limit Claude reports, and none it does not.
 const at='2026-12-26T12:00:00+00:00',fable={kind:'weekly_scoped',percent:0,resets_at:at,scope:{model:{display_name:'Fable'}}};
 const reported={five_hour:{utilization:23,resets_at:at},seven_day:{utilization:86,resets_at:at},seven_day_opus:null,seven_day_sonnet:null,limits:[{kind:'session',percent:23,resets_at:at,scope:null},{kind:'weekly_all',percent:86,resets_at:at,scope:null},fable]};
 assert.deepEqual(claudeWindows(reported),[['5 hours',23],['Weekly',86],['Weekly Fable',0]].map(([label,usedPercent])=>({label,usedPercent,resetsAt:1798286400})));
 assert.deepEqual(claudeWindows({...reported,seven_day_opus:{utilization:7,resets_at:at},limits:[fable,{...fable,scope:{model:{display_name:'Opus'}}},{kind:'weekly_scoped',percent:1,scope:null},null]}).map(w=>w.label),['5 hours','Weekly','Weekly Opus','Weekly Fable'],'Opus once, unnamed limits skipped');
 assert.throws(()=>credentialToken({}),e=>e.status==='auth_required');
 assert.throws(()=>credentialToken({claudeAiOauth:{accessToken:'test',expiresAt:1}}),e=>e.status==='token_expired');
 assert.equal(credentialToken({claudeAiOauth:{accessToken:'test',expiresAt:Date.now()+60000}}),'test');
 const calls=[];let credentials=0;
 const result=await readClaudeUsage({readCredentials:async()=>{credentials++;return {claudeAiOauth:{accessToken:'fixture',subscriptionType:'max'}}},request:async(url,options)=>{assert.equal(url,'https://api.anthropic.com/api/oauth/usage');assert.equal(options.headers.Authorization,'Bearer fixture');return {five_hour:{utilization:18}}}});
 assert.deepEqual(Object.keys(result).sort(),['plan','windows']);assert.equal(result.plan,'max');assert.equal(result.windows[0].usedPercent,18);assert.equal(credentials,1);
 let saved,status,release,count=0;
 const poll=createClaudePoller({onUsage:w=>saved=w,onStatus:s=>status=s,readUsage:()=>{count++;return new Promise(r=>release=r)}});
 const pending=poll();await poll();assert.equal(count,1);release({windows});await pending;assert.equal(status,'ok');assert.deepEqual(saved,windows);
 for(const expected of ['auth_required','token_expired','rate_limited','timeout','error']){const fail=createClaudePoller({onUsage:w=>saved=w,onStatus:s=>status=s,readUsage:async()=>{throw Object.assign(new Error('private response'),{status:expected})}});await fail();assert.equal(status,expected);assert.deepEqual(saved,windows)}
 await createClaudePoller({onUsage:()=>assert.fail('empty data must not refresh timestamp'),onStatus:s=>status=s,readUsage:async()=>({windows:[]})})();assert.equal(status,'nodata');
 // The active module stays read-only: no renewal, token endpoint or Keychain writer.
 const active=require('./claude-usage'),text=require('fs').readFileSync(require('path').join(__dirname,'claude-usage.js'),'utf8');
 assert.equal(active.renewCredentials,undefined);assert.equal(active.withRefreshLock,undefined);
 for(const banned of ['oauth/token','refresh_token','claude-keychain','add-generic-password','claude-usage-renewal'])assert(!text.includes(banned),'active module must not reference '+banned);
 assert(!require('fs').readFileSync(require('path').join(__dirname,'server.js'),'utf8').includes('claude-usage-renewal'),'server must load the read-only module');
 console.log('Claude usage tests passed: fresh quota, zero/missing, auth expiry, fixed destination, no overlapping polls, honest failure states and preserved cache.');
})().catch(e=>{console.error(e);process.exitCode=1});
