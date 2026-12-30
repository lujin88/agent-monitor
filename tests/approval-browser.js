// Run after npm ci and npx playwright-core install chromium webkit.
// All requests stay in this test. No local monitor, keys or real decisions.
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium, webkit } = require('playwright-core');

async function contrast(locator, surface) {
  const [fg, bg] = await locator.evaluate((node, selector) => [
    getComputedStyle(node).color,
    getComputedStyle(node.closest(selector)).backgroundColor
  ], surface);
  function luminance(rgb) {
    const [r,g,b] = rgb.match(/\d+/g).map(Number).map(n => n / 255)
      .map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return r * 0.2126 + g * 0.7152 + b * 0.0722;
  }
  const [low, high] = [fg, bg].map(luminance).sort((a,b) => a-b);
  const ratio = (high + 0.05) / (low + 0.05);
  assert(ratio >= 4.5, fg + ' on ' + bg + ' has contrast ' + ratio);
  return ratio.toFixed(2);
}

async function check(engine) {
  const browser = await engine.launch();
  try {
    const page = await browser.newPage({timezoneId:'UTC'});
    page.setDefaultTimeout(6000);
    const now = Date.UTC(2026,11,30,12);
    const billing = {claude:{plan:'Pro',currency:'USD',cents:19950}};
    const usage = Object.fromEntries(['claude','antigravity','codex','cursor','grok'].map((provider,i) =>
      [provider,{updatedAt:now,windows:[
        {label:'5 hours',usedPercent:23+i},
        {label:'Weekly',usedPercent:65+i}
      ]}]));
    const request = {
      id:'claude:demo', source:'claude', status:'needs_action', updatedAt:now,
      title:'检查构建文件', message:'Agent says (unverified): 请检查' + 'A'.repeat(120),
      approval:{aid:'one',tool:'Bash',command:'npm test',expiresAt:now+60000}
    };
    let sessions=[request], offline=false;
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.pathname === '/') return route.fulfill({path:path.resolve(__dirname,'../index.html')});
      if (url.pathname === '/billing') {
        const {provider,subscription} = route.request().postDataJSON();
        billing[provider] = subscription;
        return route.fulfill({json:{billing}});
      }
      if (url.pathname === '/state' && offline===401) return route.fulfill({status:401,body:''});
      if (url.pathname === '/state' && offline) return route.abort();
      if (url.pathname === '/state') return route.fulfill({json:{
        now, sessions, billing, usage,
        reports:{sources:{}}, history:{days:[{date:'2026-12-30',count:8}]}
      }});
      return route.abort();
    });
    await page.clock.setFixedTime(now);
    await page.goto('http://monitor.test/?key=synthetic');
    await page.click('#need-list .action.primary');
    const dialog = page.locator('.approval-dialog');
    for (const width of [390,768,1024,1280,1440]) {
      await page.setViewportSize({width,height:844});
      assert.equal(await dialog.locator('.approval-description').innerText(),request.message);
      assert(await dialog.evaluate(d => d.scrollWidth <= d.clientWidth &&
        d.getBoundingClientRect().right <= innerWidth && d.getBoundingClientRect().left >= 0),
        'Approval overflow at ' + width);
    }
    const deny = dialog.locator('[data-decision=deny]');
    await deny.hover();
    await deny.evaluate(node => Promise.all(node.getAnimations().map(a => a.finished)));
    const hover = await contrast(deny,'button');
    request.title = '复核新的构建文件';
    request.message = '说明已更新';
    await dialog.getByText(request.title,{exact:true}).waitFor();
    assert.equal(await dialog.locator('.approval-description').textContent(),request.message);

    // Reload directly at night, without setting data-theme or changing styles.
    await page.clock.setFixedTime(now+10*3600000);
    await page.reload();
    await page.getByText('Status out of date',{exact:true}).waitFor();
    assert.equal(await page.locator('html').getAttribute('data-theme'),'dark');
    const zero = await contrast(page.locator('#task-summary'),'.summary-band');
    const edit = await contrast(page.locator('#edit-cost'),'.summary-band');
    const button = page.getByRole('button',{name:'Edit costs',exact:true});
    // Sweep every width including the previous 384/385 and 389/390 transitions.
    const singleWidths = Array.from({length:71},(_,i)=>320+i);
    const dualWidths = [320,340,375,384,385,389,390];
    const cases = [...singleWidths.map(width=>[width,false]),...dualWidths.map(width=>[width,true])];
    for (const [width,dual] of cases) {
      if(dual && !billing.cursor){
        billing.claude.cents=16000;
        billing.cursor={currency:'EUR',cents:2000};
        await page.reload();
        await page.getByText('$160/mo + €20/mo',{exact:true}).waitFor();
      }
      await page.setViewportSize({width,height:844});
      assert.equal(await button.textContent(),'Edit costs');
      assert.equal(await page.locator('#monthly strong').textContent(),dual?'$160/mo + €20/mo':'$199.50/mo');
      assert.ok(await button.evaluate(node => {
        const range = document.createRange();
        range.selectNodeContents(node);
        const rect = node.getBoundingClientRect();
        const total = document.querySelector('#monthly strong');
        const amount = total.getBoundingClientRect();
        const prices = [...total.children];
        const intact = prices.length > 0 && prices.every(price => {
          const text = document.createRange();
          text.selectNodeContents(price);
          return text.getClientRects().length === 1 && price.getBoundingClientRect().right <= amount.right + 0.5;
        });
        const status = document.querySelector('#chat-status').getBoundingClientRect();
        return intact && node.closest('.spend').getBoundingClientRect().height === 60 &&
          range.getClientRects().length === 1 && amount.right <= rect.left &&
          Math.abs(amount.y - rect.y) < 1 && rect.right <= status.left &&
          status.right <= innerWidth && document.body.scrollWidth <= innerWidth;
      }), 'Amount and Edit costs share a row at '+width+'px');
      assert.equal(await button.evaluate(node => document.getElementById(node.getAttribute('aria-describedby')).textContent),
        dual?'total $160/mo + €20/mo':'total $199.50/mo');
    }
    await page.locator('#chat-status').focus();
    // WebKit on macOS uses Option-Tab to include buttons in keyboard navigation.
    await page.keyboard.press(engine === webkit ? 'Alt+Shift+Tab' : 'Shift+Tab');
    assert.ok(await button.evaluate(node => node.matches(':focus-visible') &&
      getComputedStyle(node).outlineStyle !== 'none'), 'Keyboard focus is visible on Edit costs');
    await page.keyboard.press('Enter');
    await page.locator('#cost-dialog[open]').waitFor();
    await page.keyboard.press('Escape');
    await page.locator('#cost-dialog').waitFor({state:'hidden'});
    assert.ok(await button.evaluate(node => node === document.activeElement), 'Escape returns focus');
    await page.keyboard.press('Space');
    await page.locator('#cost-dialog[open]').waitFor();
    await page.locator('#cost-form [name=price]').fill('199.50');
    await page.locator('#cost-form [type=submit]').click();
    await page.locator('#cost-dialog').waitFor({state:'hidden'});
    assert.ok(await button.evaluate(node => node === document.activeElement), 'Save returns focus');
    assert.equal(await button.evaluate(node => document.getElementById(node.getAttribute('aria-describedby')).textContent),
      'total $199.50/mo + €20/mo');
    assert.deepEqual(await page.locator('#monthly strong span').allTextContents(),['$199.50/mo',' + €20/mo']);
    assert.equal(await page.locator('.spend').evaluate(node => node.offsetHeight),60);
    for (const provider of Object.keys(billing)) delete billing[provider];
    await page.reload();
    await page.getByRole('button',{name:'Set monthly costs'}).waitFor();
    for (const width of [320,390,768,1440]) {
      await page.setViewportSize({width,height:844});
      const bounds = await page.evaluate(() => {
        const rect = selector => document.querySelector(selector).getBoundingClientRect();
        const card = rect('.hero'), usage = rect('#usage'), tip = rect('#tip');
        const text = document.createRange();
        text.selectNodeContents(document.querySelector('#tip'));
        return {
          left:usage.left-card.left, right:card.right-usage.right,
          pad:parseFloat(getComputedStyle(document.querySelector('.hero')).paddingLeft),
          edges:[tip.left-card.left,tip.right-card.right],
          tipRight:parseFloat(getComputedStyle(document.querySelector('#tip')).paddingRight),
          title:card.left-rect('.usage-heading h2').left,
          percentages:[...document.querySelectorAll('.usage-windows:not(#orca-memory .usage-windows)')]
            .map(row => card.right-row.querySelector('.usage-limit:last-child strong').getBoundingClientRect().right),
          inset:[card.left-rect('.usage-section').left,rect('.usage-section').right-card.right],
          text:text.getClientRects()[0].left-rect('.usage-label').left
        };
      });
      assert.deepEqual([bounds.left,bounds.right,bounds.tipRight],Array(3).fill(bounds.pad));
      assert.deepEqual(bounds.inset,[0,0]);
      assert.equal(bounds.title,0);
      assert.deepEqual(bounds.percentages,Array(5).fill(bounds.pad));
      assert.deepEqual([...bounds.edges,bounds.text],[0,0,0]);
    }
    for (const [index,currency] of ['CHF','EUR','USD'].entries()) {
      await page.getByRole('button',{name:index ? 'Edit costs' : 'Set monthly costs'}).click();
      const form = page.locator('#cost-form');
      await form.locator('[name=plan]').fill('Fixture');
      await form.locator('[name=currency]').selectOption(currency);
      await form.locator('[name=price]').fill(String(11+index));
      await form.locator('[type=submit]').click();
      await page.locator('#cost-dialog').waitFor({state:'hidden'});
      assert.equal(billing.claude.currency,currency);
      assert.equal(billing.claude.cents,(11+index)*100);
      await page.reload();
      await page.getByRole('button',{name:'Edit costs'}).click();
      assert.equal(await form.locator('[name=currency]').inputValue(),currency);
      assert.equal(await form.locator('[name=price]').inputValue(),String(11+index));
      await page.keyboard.press('Escape');
    }
    await page.clock.setFixedTime(now);
    const summary=page.locator('#task-summary');
    for(const busy of [false,true]){
      sessions=busy?[request,
        {id:'work',source:'codex',status:'running',updatedAt:now,title:'核对用量'},
        {id:'review',source:'cursor',status:'done',updatedAt:now,title:'检查完成'}]:[];
      await page.reload();
      await page.getByText(busy?'1 running · 1 awaiting action · 1 to review':'Nothing running · No approvals waiting',{exact:true}).waitFor();
      assert.equal(await page.locator('main>.need').isVisible(),busy);
      assert.equal(await page.locator('main>.running').isVisible(),busy);
      await contrast(summary,'.summary-band');
      await contrast(button,'.summary-band');
      for(const width of [320,390,768,1440]){
        await page.setViewportSize({width,height:844});
        assert.ok(await page.evaluate(()=>document.body.scrollWidth<=innerWidth));
        if(width===1440){
          const rows=await page.evaluate(()=>{
            function textTop(selector){
              const range=document.createRange();
              range.selectNodeContents(document.querySelector(selector).firstChild);
              return range.getBoundingClientRect().top;
            }
            return [['.task-summary h2','.completed h2','.spend-label'],
              ['#task-summary','#today strong','#monthly strong span']].map(row=>row.map(textTop));
          });
          for(const row of rows)assert.deepEqual(row,[row[0],row[0],row[0]]);
        }
        if(busy && width<=390){
          const order=await page.evaluate(()=>['.need','.running','.usage-section'].map(s=>document.querySelector(s).getBoundingClientRect().top));
          assert.ok(order[0]<order[1] && order[1]<order[2]);
        }
        assert.equal(await page.evaluate(()=>document.querySelector('.hero').getBoundingClientRect().left-
          document.querySelector('.usage-heading h2').getBoundingClientRect().left),0);
      }
    }
    sessions=[];
    await page.reload();
    await page.getByText('Nothing running · No approvals waiting',{exact:true}).waitFor();
    offline=true;
    await page.waitForFunction(()=>document.querySelector('#task-summary').textContent==='Monitor offline');
    assert.equal(await page.getByText('Nothing running · No approvals waiting').count(),0);
    offline=401;
    await page.waitForFunction(()=>document.querySelector('#task-summary').textContent==='Not signed in');
    // Record even intermediate writes made in a single JS task.
    await page.evaluate(()=>{
      window.statusChanges=[];
      new MutationObserver(records=>{
        for(const record of records)for(const node of record.addedNodes)window.statusChanges.push(node.textContent);
      }).observe(document.querySelector('#task-summary'),{childList:true});
    });
    sessions=[{id:'run',source:'codex',status:'running',updatedAt:now-600000,title:'核对对齐'}];
    offline=false;
    await page.getByText('1 running',{exact:true}).waitFor();
    assert.deepEqual(await page.evaluate(()=>window.statusChanges),['1 running']);
    await page.getByText('1 agent working',{exact:true}).waitFor();
    assert.equal(await page.evaluate(()=>document.querySelector('.usage-heading h2').getBoundingClientRect().top-
      document.querySelector('.running h2').getBoundingClientRect().top),0);
    sessions[0].updatedAt--;
    await page.getByText('1 quiet',{exact:true}).waitFor();
    await page.getByText('0 agents working',{exact:true}).waitFor();
    console.log(engine.name(),{hover,zero,edit});
  } finally { await browser.close(); }
}
(async()=>{for(const engine of [chromium,webkit])await check(engine)})()
  .catch(err=>{console.error(err);process.exitCode=1});
