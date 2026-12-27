'use strict';

// Coverage regressions: a supported envelope alone must never imply that the
// result row or the declared inline media were successfully measured.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { analyze, compare } = require('../lib/analyzer');
const { evaluateBudget, parseBudget } = require('../lib/budget');

const event = (type, fields) => ({ type: 'event_msg', payload: { type, ...fields } });
const response = (type, fields) => ({ type: 'response_item', payload: { type, ...fields } });
const message = (...content) => response('message', { role: 'user', content });
const user = (...content) => ({ type: 'user', message: { role: 'user', content } });
const checkpoint = payload => ({ type: 'compacted', payload });
const command = fields => event('item_completed', { item: { type: 'CommandExecution', ...fields } });
const base64 = 'YWFh'.repeat(18000);
const url = 'data:image/png;base64,' + base64;
const block = { type: 'input_image', image_url: url };
const text = 'private-legacy-command-'.repeat(3300);
const asText = rows => rows.map(row => typeof row === 'string' ? row : JSON.stringify(row)).join('\r\n') + '\r\n';
const zeroLimit = parseBudget('{"version":1,"max":{"toolOutputs":0,"largeToolOutputs":0,"mediaCount":0}}', false);
const budget = r => evaluateBudget(zeroLimit, r).status;

async function scan(...rows) {
  const bytes = Buffer.from(asText(rows));
  const r = await analyze([bytes.subarray(0, 14), bytes.subarray(14, 65537), bytes.subarray(65537)]);
  assert.equal(r.lines, rows.length);
  assert.equal(r.bytes, bytes.length);
  for (const key of ['bytes', 'mediaBytes', 'toolCalls', 'toolOutputBytes', 'unknown', 'malformed']) {
    assert.equal(r.buckets.reduce((acc, b) => acc + b[key], 0), r[key]);
  }
  assert.doesNotMatch(JSON.stringify(r), /private-legacy|YWFh|data:image|internal-probe/);
  return r;
}

test('an exec completion with stdout plus aggregated output is precisely one physical result row', async () => {
  const row = event('exec_command_end', { call_id: 'internal-probe', stdout: text, aggregated_output: text, exit_code: 0 });
  const r = await scan(row);
  assert.equal(r.toolOutputs, 1);
  assert.equal(r.toolCalls, 0);
  assert.equal(r.toolOutputBytes, Buffer.byteLength(asText([row])));
  assert.equal(r.largeToolOutputs, 1);
  assert.equal(r.findings[0].bytes, r.bytes);
  assert.equal(budget(r), 'exceeded');
  assert.deepEqual(r.warnings, []);
});

test('MCP completions handle tagged successes, direct result bodies and errors without inferring invocations', async () => {
  const content = [{ type: 'image', mimeType: 'image/png', data: base64 }];
  const invocation = { server: 'internal-probe', tool: 'inspect', arguments: {} };
  const done = result => event('mcp_tool_call_end', { invocation, result });
  const r = await scan(done({ Ok: { content } }), done({ content }), done({ Err: 'internal-probe' }));
  assert.equal(r.toolOutputs, 3);
  assert.equal(r.largeToolOutputs, 2);
  assert.equal(r.toolOutputBytes, r.bytes);
  assert.equal(r.mediaBytes, base64.length * 2);
  assert.equal(r.repeatedMediaBytes, base64.length);
  assert.equal(r.toolCalls, 0);
  assert.equal(r.repeatedCalls, 0);
  assert.equal(budget(r), 'exceeded');
  assert.deepEqual(r.warnings, []);
});

test('dynamic response content is measured in both spellings without counting a new request', async () => {
  const r = await scan(
    event('dynamic_tool_call_response', { content_items: [{ type: 'inputImage', imageUrl: url }] }),
    event('dynamic_tool_call_response', { contentItems: [{ type: 'inputAudio', audioUrl: 'data:audio/wav;base64,' + base64 }] }),
    event('dynamic_tool_call_response', { error: 'internal-probe' })
  );
  assert.equal(r.mediaCount, 2);
  assert.equal(r.repeatedMediaBytes, base64.length);
  assert.equal(r.toolOutputs, 3);
  assert.equal(r.largeToolOutputs, 2);
  assert.equal(r.toolCalls, 0);
  assert.equal(budget(r), 'exceeded');
  assert.deepEqual(r.warnings, []);
});

test('raw response result rows, camelCase command completions and inline MCP-style data are measurable', async () => {
  const raw = item => event('raw_response_item', { item });
  const data = { type: 'image', mimeType: 'image/png', data: base64 };
  const r = await scan(
    raw({ type: 'function_call_output', output: text }),
    raw({ type: 'custom_tool_call_output', output: [data] }),
    command({ aggregatedOutput: text }), command({ aggregated_output: text }),
    command({ aggregated_output: text, aggregatedOutput: text }),
    response('function_call_output', { output: [data] })
  );
  assert.equal(r.toolOutputs, 6);
  assert.equal(r.toolOutputBytes, r.bytes);
  assert.equal(r.largeToolOutputs, 6);
  assert.equal(r.toolCalls, 0);
  assert.equal(r.mediaBytes, 2 * base64.length);
  assert.equal(r.repeatedMediaBytes, base64.length);
  assert.equal(budget(r), 'exceeded');
  assert.deepEqual(r.warnings, []);
});

test('unreadable result bodies preserve the physical tag and prevent a successful coverage check', async () => {
  for (const row of [
    response('function_call_output', { call_id: 'internal-probe' }),
    response('custom_tool_call_output', { output: { content: block } }),
    user({ type: 'tool_result', content: { type: 'image', source: { type: 'base64', data: base64 } } }),
    event('mcp_tool_call_end', { result: { Ok: { content: block } } }),
    event('mcp_tool_call_end', { result: { unsupported: true } }),
    event('dynamic_tool_call_response', { content_items: block }),
    event('exec_command_end', { stdout: { unsupported: true } }),
  ]) {
    const r = await scan(row);
    assert.equal(r.toolOutputs, 1);
    assert.equal(r.mediaBytes, 0);
    assert.deepEqual(r.warnings, ['unknown_content']);
    assert.equal(budget(r), 'incomplete');
  }
});

test('required media fields reject empty, missing, non-string and unsupported sources', async () => {
  for (const invalid of [
    { type: 'input_image' }, { type: 'input_image', image_url: '' },
    { type: 'input_image', image_url: '   ' }, { type: 'input_image', image_url: 42 },
    { type: 'input_audio', input_audio: { format: 'wav', data: null } },
    { type: 'input_audio', audio_url: false }, { type: 'input_audio' },
    { type: 'inputImage', imageUrl: {} }, { type: 'inputAudio', audioUrl: null },
    { type: 'input_video', video_url: null }, { type: 'input_file', file_data: '' },
  ]) {
    const r = await scan(message(invalid));
    assert.equal(r.invalidMedia, 1);
    assert.deepEqual(r.warnings, ['invalid_media']);
    assert.equal(budget(r), 'incomplete');
  }
  for (const source of [{ type: 'unknown', data: base64 }, { type: 'base64', data: '' }, { type: 'url', url: null }]) {
    const r = await scan(user({ type: 'audio', source }));
    assert.equal(r.mediaBytes, 0);
    assert.deepEqual(r.warnings, ['invalid_media']);
    assert.equal(budget(r), 'incomplete');
  }
});

test('valid media alternatives and absent optional fields stay distinguishable from damaged fields', async () => {
  const r = await scan(
    message({ type: 'input_audio', input_audio: { data: base64, format: 'wav' } }),
    response('function_call_output', { output: '' }),
    event('mcp_tool_call_end', { result: { Err: 'internal-probe' } }),
    checkpoint({ replacement_history: null }), checkpoint({}),
    event('item_started', { item: { type: 'FunctionCallOutput' } })
  );
  assert.equal(r.invalidMedia, 0);
  assert.equal(r.mediaBytes, base64.length);
  assert.equal(r.toolOutputs, 2);
  assert.deepEqual(r.warnings, []);
  const ref = await scan(message({ type: 'input_image', file_id: 'internal-probe' },
    { type: 'input_audio', file_id: 'internal-probe' }));
  assert.equal(ref.externalMedia, 2);
  assert.equal(ref.invalidMedia, 0);
  assert.deepEqual(ref.warnings, ['external_media']);
  const doc = await scan(user({ type: 'document', source: { type: 'file', file_id: 'internal-probe' } }));
  assert.deepEqual(doc.warnings, ['external_media']);
});

test('invalid message and history containers do not masquerade as empty arrays', async () => {
  for (const row of [
    response('message'), response('message', { content: block }),
    checkpoint({ replacement_history: { type: 'message', content: [block, block] } }),
    checkpoint({ guardian_history: true }),
    checkpoint({ replacement_history: [], replacement_history_metadata: [{}] }),
    checkpoint({ replacement_history: [{ type: 'message', content: null }] }),
    event('user_message', { images: url }),
  ]) {
    const r = await scan(row);
    assert.equal(r.mediaBytes, 0);
    assert.deepEqual(r.warnings, ['unknown_content']);
    assert.equal(budget(r), 'incomplete');
  }
  const r = await scan(message(block, { type: 'input_audio', audio_url: '' }));
  assert.equal(r.mediaBytes, base64.length);
  assert.equal(r.invalidMedia, 1);
  assert.equal(budget(r), 'incomplete');
});

test('a generic system subtype cannot claim Claude coverage', async () => {
  const r = await scan({ type: 'system', subtype: 'arbitrary_not_supported', text: 'internal-probe' });
  assert.equal(r.format, 'unknown');
  assert.equal(r.recognized, 0);
  assert.equal(r.unknown, 1);
  assert.deepEqual(r.warnings, ['unknown', 'unrecognized']);
  assert.equal(budget(r), 'incomplete');
  const known = await scan({ type: 'system', subtype: 'turn_duration' }, { type: 'system', subtype: 'compact_boundary' });
  assert.equal(known.format, 'claude');
  assert.equal(known.compactions, 1);
  assert.deepEqual(known.warnings, []);
});

test('duplicate object keys, including escaped spellings, cannot silently replace media or tool arguments', async () => {
  const prefix = '{"type":"response_item","payload":{"type":"message","content":[' + JSON.stringify(block) + '],';
  const r = await scan(prefix + '"content":[]}}', prefix + '"co\\u006etent" : []}}', message(block));
  assert.equal(r.malformed, 2);
  assert.equal(r.recognized, 1);
  assert.equal(r.mediaCount, 1);
  assert.deepEqual(r.warnings, ['malformed']);
  assert.equal(budget(r), 'incomplete');
  const call = response('function_call', { name: 'inspect', arguments: '{"a":1,"\\u0061":2}' });
  const args = await scan(call, call);
  assert.equal(args.toolCalls, 2);
  assert.equal(args.unmatchedCalls, 2);
  assert.equal(args.repeatedCalls, 0);
  assert.deepEqual(args.warnings, ['partial_arguments']);
  const valid = await scan(message({ type: 'input_text', text: '{"x": 1, "x": 2}' }, { type: 'input_text', text: 'x' }));
  assert.deepEqual(valid.warnings, []);
});

test('safe aggregate differences include compaction notices and coverage counts', async () => {
  const a = await scan(checkpoint({}), message({ type: 'input_image', image_url: false }));
  const b = await scan({ type: 'system', subtype: 'compact_boundary' }, { ...user(), isCompactSummary: true });
  const pair = compare(a, b);
  assert.equal(pair.delta.compactionNotices, 1);
  assert.equal(pair.delta.invalidMedia, -1);
  assert.equal(pair.delta.compactions, 0);
  assert.equal(compare(b, a).delta.compactionNotices, -1);
});

test('CLI strict and budget modes reject unreadable records without disclosing inputs', () => {
  const input = asText([message({ type: 'input_image', image_url: '' }), { type: 'system', subtype: 'internal-probe' }]);
  for (const options of [['--strict'], ['--budget', require.resolve('../examples/budget.json')]]) {
    const result = spawnSync(process.execPath, [require.resolve('../bin/turnbloat'), '--json', ...options, '-'],
      { input, encoding: 'utf8', windowsHide: true, timeout: 15000 });
    assert.equal(result.status, 1);
    assert.equal(result.stderr, '');
    const r = JSON.parse(result.stdout);
    assert.ok(r.warnings.includes('invalid_media'));
    if (options[0] === '--budget') assert.equal(r.budget.status, 'incomplete');
    assert.doesNotMatch(result.stdout, /internal-probe/);
  }
});
