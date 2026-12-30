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
    const request = {
      id:'claude:demo', source:'claude', status:'needs_action', updatedAt:now,
      title:'检查构建文件', message:'Agent says (unverified): 请检查' + 'A'.repeat(120),
      approval:{aid:'one',tool:'Bash',command:'npm test',expiresAt:now+60000}
    };
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.pathname === '/') return route.fulfill({path:path.resolve(__dirname,'../index.html')});
      if (url.pathname === '/billing') {
        const {provider,subscription} = route.request().postDataJSON();
        billing[provider] = subscription;
        return route.fulfill({json:{billing}});
      }
      if (url.pathname === '/state') return route.fulfill({json:{
        now, sessions:[request], billing, usage:{},
        reports:{sources:{}}, history:{days:[]}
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
    await page.getByText('Online',{exact:true}).waitFor();
    assert.equal(await page.locator('html').getAttribute('data-theme'),'dark');
    const amount = await contrast(page.locator('#monthly strong'),'.section-body');
    const edit = await contrast(page.locator('#edit-cost'),'.section-body');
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
        await page.getByText('$160 + €20',{exact:true}).waitFor();
      }
      await page.setViewportSize({width,height:844});
      assert.equal(await button.textContent(),'Edit costs');
      assert.equal(await page.locator('#monthly strong').textContent(),dual?'$160 + €20':'$199.50');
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
        const center = r => r.y + r.height / 2, row = node.closest('.spend').getBoundingClientRect();
        return intact && range.getClientRects().length === 1 && amount.right <= rect.left &&
          Math.abs(center(amount) - center(rect)) < 1 && rect.height >= 44 && rect.right <= row.right + 0.5 &&
          row.right <= innerWidth && document.body.scrollWidth <= innerWidth;
      }), 'Amount and Edit costs share a row at '+width+'px');
      assert.equal(await button.evaluate(node => document.getElementById(node.getAttribute('aria-describedby')).textContent),
        dual?'total $160 + €20 per month':'total $199.50 per month');
    }
    await page.locator('#today').focus();
    // WebKit on macOS uses Option-Tab to include buttons in keyboard navigation.
    await page.keyboard.press(engine === webkit ? 'Alt+Tab' : 'Tab');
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
      'total $199.50 + €20 per month');
    assert.deepEqual(await page.locator('#monthly strong span').allTextContents(),['$199.50',' + €20']);
    console.log(engine.name(),{hover,amount,edit});
  } finally { await browser.close(); }
}
Promise.all([chromium,webkit].map(check))
  .catch(err=>{console.error(err);process.exitCode=1});
