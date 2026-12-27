import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { browserTest } from './harness.mjs';
import engine from '../lib/analyzer.js';
import samples from '../examples/samples.js';

const analyze = text => engine.analyze([Buffer.from(text)]);
const url = new URL('../index.html', import.meta.url);
const marker = randomUUID();
const encoded = Buffer.from('local-test-' + marker).toString('base64');
const content = JSON.stringify({ type: 'input_image', image_url: 'data:image/png;base64,' + encoded });
const text = [
  '{"type":"session_meta","payload":{"id":"' + marker + '"}}',
  '{"type":"response_item","payload":{"type":"message","role":"user","content":[' + content + ']}}',
  '<p>invalid line ' + marker + '</p>',
  '{"type":"compacted","payload":{"replacement_history":[{"type":"message","content":[' + content + ']}]}}',
  '{"type":"response_item","payload":{"type":"message","role":"user","content":[' +
    '{"type":"input_image","image_url":"https://example.invalid/' + marker + '"},' +
    '{"type":"unsupported_test_block","value":"' + marker + '"}]}}',
  '',
].join('\r\n');
const file = { name: marker + '.jsonl', mimeType: 'application/x-ndjson', buffer: Buffer.from(text) };
const local = await analyze(text);
const a = await analyze(samples.codex());
const b = await analyze(samples.claude());

await browserTest(url.href, async (page, { audit, download }) => {
  const exportReport = async () => JSON.parse(await download('#export'));
  await page.locator('#plot-0').waitFor({ state: 'visible' });
  assert.deepEqual(await exportReport(), a);
  await audit('single');
  for (const line of [9, 59]) {
    await page.locator('#target-' + line).click();
    assert.equal(await page.locator('#line-number').inputValue(), String(line));
    assert.equal(await page.locator('#target-' + line).getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('.line-links button').count(), 2);
  }
  await page.locator('#line-number').fill('9');
  await page.locator('#line-number').press('Enter');
  await page.locator('#next-column').click();
  assert.equal(await page.locator('#line-number').inputValue(), '10');
  await page.locator('#log-scale').check();
  await page.locator('#guide').click();
  await page.locator('#close-dialog').click();
  await page.locator('#compare').click();
  await page.locator('#example-claude').click();
  await page.locator('#plot-1').waitFor({ state: 'visible' });
  assert.deepEqual(await exportReport(), engine.compare(a, b));
  await page.locator('#more-stats > summary').click();
  const cells = await page.locator('.totals .delta').allTextContents();
  assert.ok(cells.length >= 25 && cells.every(cell => cell !== '—'));
  assert.match(await page.locator('[data-metric="toolOutputs"] th').innerText(), /rows/);
  await page.locator('#more-stats > summary').click();
  await page.locator('#language').click();
  await page.setViewportSize({ width: 375, height: 812 });
  await audit('mobile comparison');
  await page.locator('#open-file').setInputFiles(file);
  await page.waitForFunction(() => !document.getElementById('dialog').open && !document.getElementById('plot-1'));
  assert.equal(local.malformed, 1);
  assert.equal(local.repeatedMediaCount, 1);
  assert.equal(local.externalMedia, 1);
  assert.equal(local.unknownBlocks, 1);
  assert.ok(local.warnings.includes('external_media'));
  assert.ok(local.warnings.includes('unknown_content'));
  assert.deepEqual(await exportReport(), local);
  for (const value of [marker, encoded]) {
    assert.ok(!(await page.locator('body').innerText()).includes(value));
    assert.ok(!JSON.stringify(local).includes(value));
  }
  await page.locator('#clear').click();
  assert.equal(await page.locator('#plot-0').count(), 0);
  await page.locator('#sample-b').click();
  assert.deepEqual(await exportReport(), b);
});
