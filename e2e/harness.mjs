import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { chromium, firefox, webkit } from 'playwright';

const require = createRequire(import.meta.url);
const engines = { chromium, firefox, webkit, chrome: chromium, msedge: chromium };

export async function browserTest(url, exercise) {
  const selected = process.argv.slice(2);
  const names = selected.length ? selected : ['chromium'];
  let failed = false;
  for (const name of names) {
    const engine = engines[name];
    if (!engine) throw new Error('Unknown browser: ' + name);
    const browser = await engine.launch(['chrome', 'msedge'].includes(name) ? { channel: name } : {});
    try {
      const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1410, height: 950 }, offline: true });
      const page = await context.newPage();
      page.setDefaultTimeout(12_000);
      const errors = [];
      const outbound = [];
      page.on('pageerror', error => errors.push(error.message));
      page.on('request', request => {
        if (/^(https?|wss?):/i.test(request.url())) outbound.push(request.url());
      });
      page.on('websocket', () => outbound.push('WebSocket'));
      await page.addInitScript({ path: require.resolve('axe-core/axe.min.js') });
      await page.goto(url);
      async function audit(label) {
        const size = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
        assert.ok(size[0] <= size[1] + 1, 'Page overflows ' + label + ': ' + size);
        const violations = await page.evaluate(async () => {
          const result = await window.axe.run(document, {
            runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] },
          });
          return result.violations.map(v => ({ id: v.id, impact: v.impact, examples: v.nodes.slice(0, 3).map(n => [n.target, n.failureSummary]) }));
        });
        if (violations.length) console.warn(label, JSON.stringify(violations));
        assert.deepEqual(violations.filter(v => ['critical', 'serious'].includes(v.impact)), [], 'Accessibility issues in ' + label);
      }
      async function download(selector) {
        const event = page.waitForEvent('download');
        await page.locator(selector).click();
        const result = await event;
        assert.equal(await result.failure(), null);
        return readFile(await result.path(), 'utf8');
      }
      await exercise(page, { audit, download });
      assert.deepEqual(errors, [], 'Uncaught browser errors');
      assert.deepEqual(outbound, [], 'Unexpected network attempts');
      console.log('PASS', name, browser.version(), 'offline');
      await context.close();
    } catch (error) {
      failed = true;
      console.error('FAIL', name, browser.version(), error);
    } finally {
      await browser.close();
    }
  }
  if (failed) process.exitCode = 1;
}
