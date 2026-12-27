'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { analyze } = require('../lib/analyzer.js');
const { evaluateBudget } = require('../lib/budget.js');

const data = 'YWJj'.repeat(18000);
const simulate = rows => analyze([Buffer.from(rows.map(r => JSON.stringify(r)).join('\n') + '\n')]);
const attachment = entry => ({ type: 'attachment', uuid: 'private-uuid', attachment: entry });
const event = payload => ({ type: 'event_msg', payload });
const limits = [{ target: 'max', metric: 'mediaCount', limit: 0 }];

test('direct attachments and file attachments contribute their physical media bytes', async () => {
  const direct = { type: 'image', source: { type: 'base64', data } };
  const file = { type: 'file', content: { type: 'image', file: { base64: data } } };
  const result = await simulate([attachment(direct), attachment(file)]);
  assert.equal(result.recognized, 2);
  assert.equal(result.mediaBytes, 144000);
  assert.equal(result.repeatedMediaBytes, 72000);
  assert.deepEqual(result.warnings, []);
  assert.equal(evaluateBudget(limits, result).status, 'exceeded');
  assert.doesNotMatch(JSON.stringify(result), /private-uuid|YWJj/);
});

test('unsupported attachments and local image paths expose a coverage gap without opening files', async () => {
  const other = await simulate([attachment({ type: 'extension', content: [{ type: 'image', data }] })]);
  assert.equal(other.unknownBlocks, 1);
  assert.equal(other.mediaBytes, 0);
  const external = await simulate([event({ type: 'user_message', local_images: ['never-open-this.png'] })]);
  assert.equal(external.externalMedia, 1);
  assert.equal(external.mediaBytes, 0);
  assert.doesNotMatch(JSON.stringify(external), /never-open/);
  for (const result of [other, external]) assert.equal(evaluateBudget(limits, result).status, 'incomplete');
});

test('unclassified result types, unexpected tool roles and missing command output do not pass silently', async () => {
  const done = item => event({ type: 'item_completed', item });
  for (const input of [
    done({ type: 'CommandExecution', status: 'completed', exitCode: 0 }),
    done({ type: 'FunctionCallOutput', kind: 'new-kind', output: 'some value' }),
    { type: 'assistant', message: { content: [{ type: 'tool_result', content: 'unexpected' }] } },
  ]) {
    const result = await simulate([input]);
    assert.ok(result.warnings.includes('unknown_content'));
    assert.equal(evaluateBudget(limits, result).status, 'incomplete');
  }
});
