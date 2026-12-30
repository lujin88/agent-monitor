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
    const request = {
      id:'claude:demo', source:'claude', status:'needs_action', updatedAt:now,
      title:'检查构建文件', message:'Agent says (unverified): 请检查' + 'A'.repeat(120),
      approval:{aid:'one',tool:'Bash',command:'npm test',expiresAt:now+60000}
    };
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.pathname === '/') return route.fulfill({path:path.resolve(__dirname,'../index.html')});
      if (url.pathname === '/state') return route.fulfill({json:{
        now, sessions:[request], billing:{claude:{currency:'EUR',cents:1000}}, usage:{},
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
    await page.getByText('0 agents working',{exact:true}).waitFor();
    assert.equal(await page.locator('html').getAttribute('data-theme'),'dark');
    const zero = await contrast(page.locator('#pulse strong'),'.section-body');
    const edit = await contrast(page.locator('#edit-cost'),'.hero');
    await page.setViewportSize({width:390,height:844});
    const button = page.getByRole('button',{name:/^Edit costs, total /});
    assert.equal(await button.textContent(),'Edit costs');
    assert.ok(await button.evaluate(node => {
      const range = document.createRange();
      range.selectNodeContents(node);
      const rect = node.getBoundingClientRect();
      const status = document.querySelector('#chat-status').getBoundingClientRect();
      return range.getClientRects().length === 1 && rect.left >= 0 && rect.right <= status.left &&
        status.right <= innerWidth && document.body.scrollWidth <= innerWidth;
    }), 'Edit costs fits beside monitor status on mobile');
    console.log(engine.name(),{hover,zero,edit});
  } finally { await browser.close(); }
}
(async()=>{for(const engine of [chromium,webkit])await check(engine)})()
  .catch(err=>{console.error(err);process.exitCode=1});
