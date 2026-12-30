const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const {JSDOM}=require('jsdom');
const html=fs.readFileSync(__dirname+'/index.html','utf8');
const doc=new JSDOM(html).window.document;
const ctx=vm.createContext({
 $:id=>doc.getElementById(id),mark:()=>doc.createElement('i'),
 el:(tag,cls,text)=>Object.assign(doc.createElement(tag),{className:cls||'',textContent:text??''}),
 ago:()=>'',until:()=>''
});
vm.runInContext(html.slice(html.indexOf('function windowLabel('),html.indexOf('\nlet latest')),ctx);
const a={plan:'<b>Fixture</b>',currency:'USD',cents:101,renewal:'2028-01-10',next:{plan:'Future',cents:200}};
const billing={antigravity:a,codex:{...a,cents:20},cursor:{currency:'EUR',plan:'Second',cents:500}};
assert.equal(ctx.toCents('1,01'),101);
assert.equal(ctx.toCents('0.2'),20);
assert.equal(ctx.monthlyTotal(billing),'$1.21/mo + €5/mo');
const render=billing=>ctx.renderUsage({billing,usage:{},usageStatus:{},now:Date.UTC(2028,0,1)});
render({});
const order=['Claude','Antigravity','Codex','Cursor','Grok Bot','Orca'];
assert.deepEqual([...doc.querySelectorAll('.usage-name')].map(x=>x.textContent),order);
const providers=[...doc.querySelectorAll('select[name=provider] option')];
assert.deepEqual(providers.map(o=>o.value),['claude','antigravity','codex','cursor']);
assert.match(providers.at(-1).textContent,/Cursor.*Grok Bot/);
assert.equal(ctx.$('edit-cost').textContent,'Set monthly costs');
render({...billing,grok:a});
assert.equal(ctx.$('edit-cost').textContent,'Edit costs');
assert.equal(ctx.$('edit-cost').getAttribute('aria-label'),'Edit costs');
const description=ctx.$('edit-cost').getAttribute('aria-describedby');
assert.equal(ctx.$(description).textContent,'total $1.21/mo + €5/mo');
assert.equal(doc.querySelector('#monthly strong').textContent,'$1.21/mo + €5/mo');
assert.equal(doc.querySelectorAll('.cost-info strong').length,3);
assert.equal(doc.querySelector('.grok .cost-info').textContent,'Included with Cursor');
assert.equal(doc.querySelector('.grok .window-status'),null);
assert.equal(doc.querySelector('.cost-info b'),null);
assert.match(doc.querySelector('.cost-info').textContent,/Jan 10 → Future \$2\/mo/);
render({});
assert.equal(doc.querySelectorAll('.cost-info').length,0);
assert.equal(ctx.$('edit-cost').hasAttribute('aria-describedby'),false);
assert.equal(ctx.$(description).textContent,'');
console.log('Billing UI: empty state, safe text, mixed currencies, cents and scheduled changes passed.');

(async()=>{
  ctx.AbortSignal=AbortSignal;
  ctx.setupBilling();
  const form=doc.getElementById('cost-form'),error=doc.getElementById('cost-error');
  form.elements.price.value='9';
  for(const status of [400,500,null]){
    ctx.api=async()=>{if(!status)throw new Error('offline');return {ok:false,status}};
    form.onsubmit({preventDefault(){}});
    await new Promise(resolve=>setImmediate(resolve));
    assert.match(error.textContent,status===400?/amount and date/:/Agent Monitor is online/);
    assert(!form.elements.provider.disabled);
  }
})().catch(error=>{console.error(error);process.exitCode=1});
