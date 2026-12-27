'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { analyze, compare, limits } = require('../lib/analyzer');
const samples = require('../examples/samples');

const codex = (type, payload, time) => ({ type, payload, timestamp: time });
const item = (type, fields) => codex('response_item', { type, ...fields });
const call = (args, name = 'inspect', namespace) =>
  item('function_call', { arguments: args, name, namespace });
const cp = (time, history = []) => codex('compacted', { replacement_history: history }, time);
const claude = (type, content) => ({ type, message: { role: type, content } });
const use = input => ({ type: 'tool_use', name: 'inspect', input });
const image = data => ({ type: 'image', source: { type: 'base64', media_type: 'image/png', data } });
const toolResult = content => ({ type: 'tool_result', tool_use_id: 'any', content });
const asLine = row => JSON.stringify(row) + '\n';
const scan = s => analyze([Buffer.from(s)]);
const rows = (...entries) => scan(entries.map(asLine).join(''));
const ofKind = (r, kind) => r.findings.filter(f => f.kind === kind);

function* split(bytes, width) {
  for (let i = 0; i < bytes.length; i += width) yield bytes.subarray(i, i + width);
}

function assertTotals(r) {
  assert.equal(r.lines, r.records + r.blank + r.skipped + r.malformed);
  assert.equal(r.records, r.unknown + r.recognized);
  assert.ok(r.buckets.length <= limits.buckets);
  assert.ok(r.findings.length <= limits.findings);
  let end = 0;
  for (const bucket of r.buckets) {
    assert.equal(bucket.startLine, end + 1);
    assert.ok(bucket.endLine >= bucket.startLine);
    assert.ok(bucket.repeatedMediaBytes <= bucket.mediaBytes);
    assert.ok(bucket.mediaBytes <= bucket.bytes);
    end = bucket.endLine;
  }
  assert.equal(end, r.lines);
  for (const key of ['bytes', 'mediaBytes', 'repeatedMediaBytes', 'compactions', 'toolCalls',
    'repeatedCalls', 'toolOutputBytes', 'malformed', 'skipped', 'unknown']) {
    assert.equal(r.buckets.reduce((sum, b) => sum + b[key], 0), r[key], key);
  }
  assert.deepEqual(JSON.parse(JSON.stringify(r)), r);
}

test('empty, blank, primitive and unsupported inputs have separate guidance', async () => {
  const progress = [];
  const empty = await analyze([], { onProgress: n => progress.push(n) });
  assert.deepEqual(progress, [0]);
  assert.deepEqual(empty.warnings, ['empty']);
  assertTotals(empty);
  const blank = await scan('\ufeff \t\n \r\n\t');
  assert.equal(blank.blank, 3);
  assert.deepEqual(blank.warnings, ['empty']);
  const unknown = await rows(null, 42, {}, [], { type: 'user', content: 'bare' }, { type: 'bogus' }, item('future_type'));
  assert.equal(unknown.format, 'unknown');
  assert.equal(unknown.unknown, 7);
  assert.deepEqual(unknown.warnings, ['unknown', 'unrecognized']);
  assertTotals(unknown);
});

test('all byte split points preserve UTF-8, BOM, CRLF, bare CR, LF and no final LF', async () => {
  const a = '\ufeff' + JSON.stringify(claude('user', '资料 📚')) + '\r\n';
  const b = JSON.stringify(cp()) + '\r';
  const bytes = Buffer.from(a + b + '\n\n' + '{"cut":');
  const reference = await analyze([bytes]);
  assert.equal(reference.bytes, bytes.length);
  assert.equal(reference.lines, 4);
  assert.equal(reference.blank, 1);
  assert.equal(reference.malformed, 1);
  assert.equal(reference.format, 'mixed');
  assert.equal(reference.buckets[0].bytes, Buffer.byteLength(a));
  assert.equal(reference.buckets[1].bytes, Buffer.byteLength(b) + 1);
  assert.equal(reference.findings.at(-1).startLine, 4);
  assert.equal(reference.findings.at(-1).reason, 'invalid_json');
  for (let i = 0; i <= bytes.length; i++) {
    const chunks = [bytes.subarray(0, i), Buffer.alloc(0), bytes.subarray(i)];
    assert.deepEqual(await analyze(chunks), reference);
  }
  assert.deepEqual(await analyze(split(bytes, 1)), reference);
  const cr = await analyze(split(Buffer.from('a\rb\r\r'), 1));
  assert.equal(cr.lines, 3);
  assert.equal(cr.blank, 1);
  assert.equal(cr.bytes, 5);
  assertTotals(reference);
});

test('leading BOM is special only at file start; broken UTF-8 is local to one line', async () => {
  const valid = Buffer.from(asLine(cp()));
  const data = Buffer.concat([valid, Buffer.from([0xc3, 0x28, 0x0a]), Buffer.from('\ufeff'), valid, valid]);
  const r = await analyze(split(data, 3));
  assert.equal(r.lines, 4);
  assert.equal(r.compactions, 2);
  assert.equal(r.invalidUtf8, 1);
  assert.equal(r.malformed, 2);
  assert.ok(r.warnings.includes('invalid_utf8'));
  assert.deepEqual(ofKind(r, 'malformed').map(f => f.reason), ['invalid_utf8', 'invalid_json']);
  assertTotals(r);
});

test('Codex inline media copies in replacement_history count, tool replays do not', async () => {
  const audio = { type: 'input_audio', audio_url: 'data:audio/wav;base64,QUJDRA==' };
  const result = item('custom_tool_call_output', { output: [audio] });
  const actual = item('custom_tool_call', { name: 'render', input: 'render()' });
  const snapshot = cp(undefined, [result.payload, { item: actual.payload }]);
  const r = await rows(actual, result, snapshot, snapshot);
  assert.equal(r.format, 'codex');
  assert.equal(r.mediaBytes, 24);
  assert.equal(r.repeatedMediaBytes, 16);
  assert.equal(r.compactionMediaBytes, 16);
  assert.equal(r.compactionRepeatedMediaBytes, 16);
  assert.equal(r.compactionBytes, Buffer.byteLength(asLine(snapshot)) * 2);
  assert.equal(r.toolCalls, 1);
  assert.equal(r.repeatedCalls, 0);
  assert.equal(r.toolOutputs, 1);
  assert.equal(r.toolOutputBytes, Buffer.byteLength(asLine(result)));
  assert.deepEqual(ofKind(r, 'repeated_media').map(f => [f.firstLine, f.startLine, f.bytes, f.groupId]),
    [[2, 3, 8, 1], [2, 4, 8, 1]]);
  const group = ofKind(r, 'compact_cluster')[0];
  assert.equal(group.bytes, r.compactionBytes);
  assert.equal(group.repeatedMediaBytes, 16);
  assert.equal(group.durationMs, null);
  assertTotals(r);
});

test('media matching ignores headers and ASCII whitespace but excludes prose, URLs, local paths and malformed payloads', async () => {
  const url = 'data:image/png;base64,QUJDRA==';
  const r = await rows(
    item('message', { content: [
      { type: 'input_text', text: url },
      { type: 'input_image', image_url: 'https://example.invalid/image' },
      { type: 'input_image', image_url: 'file:///not-read' },
      { type: 'input_image', image_url: url },
      { type: 'input_image', image_url: 'data:image/png;base64,====' },
      { type: 'input_image', image_url: 'data:image/png;base64,AB!C' },
    ] }),
    codex('event_msg', { type: 'user_message', images: [url] }),
    codex('event_msg', { type: 'item_completed', item: { type: 'UserMessage',
      content: [{ type: 'image', image_url: url }] } }),
    item('image_generation_call', { result: 'QUJDRA==' }),
    claude('user', [image('QUJ\tD\r\nRA=='), toolResult([image('QUJDRA==')])]),
    claude('assistant', [use({ image: image('QUJDRA==') })]),
    claude('user', [image('A'), image('AA='), image('A===')])
  );
  assert.equal(r.mediaCount, 6);
  assert.equal(r.mediaBytes, 48);
  assert.equal(r.repeatedMediaCount, 5);
  assert.equal(r.invalidMedia, 5);
  assert.ok(r.warnings.includes('invalid_media'));
  assert.equal(r.repeatedMediaBytes, 40);
  assert.equal(r.toolOutputs, 1);
  assert.equal(r.toolCalls, 1);
  assert.ok(r.warnings.includes('mixed'));
  assertTotals(r);
});

test('Claude output rows count once with multiple results; media findings may share that row', async () => {
  const row = claude('user', [toolResult([image('QUJD')]), toolResult([image('QUJD')])]);
  row.toolUseResult = { content: [image('QUJD')] };
  const r = await rows(row);
  assert.equal(r.mediaCount, 2);
  assert.equal(r.repeatedMediaCount, 1);
  assert.equal(r.toolOutputs, 1);
  assert.equal(r.toolOutputBytes, r.bytes);
  assert.equal(ofKind(r, 'repeated_media')[0].firstLine, 1);
  assertTotals(r);
});

test('large tool threshold is measured in source bytes including line terminators', async () => {
  const make = n => asLine(item('function_call_output', { output: '字'.repeat(5) + 'x'.repeat(n) }));
  const pad = limits.largeToolBytes - Buffer.byteLength(make(0));
  const r = await scan(make(pad - 1) + make(pad) + make(pad + 1));
  assert.equal(r.toolOutputs, 3);
  assert.equal(r.largeToolOutputs, 2);
  assert.equal(r.toolOutputBytes, 3 * limits.largeToolBytes);
  assert.deepEqual(ofKind(r, 'large_tool_output').map(f => f.startLine), [2, 3]);
  assertTotals(r);
});

test('tool equality preserves format, namespace, name, arrays and opaque text', async () => {
  const a = '{"a":{"c":[1,2],"b":3}}';
  const b = ' { "a" : {"b":3,"c":[1,2]}}';
  const r = await rows(
    call(a), call(b), call(a, 'other'), call(a, 'inspect', 'other'),
    call('{"a":{"b":3,"c":[2,1]}}'), item('custom_tool_call', { name: 'inspect', input: a }),
    item('custom_tool_call', { name: 'inspect', input: b }),
    claude('assistant', [use(JSON.parse(a)), use(JSON.parse(b))]),
    call('{"__proto__":{"turnbloatTestMarker":true}}'),
    call('{"__proto__":{"turnbloatTestMarker":true}}'),
    call('{"constructor":1}'), call('{}')
  );
  assert.equal(r.toolCalls, 13);
  assert.equal(r.repeatedCalls, 3);
  assert.deepEqual(ofKind(r, 'repeated_call').map(f => [f.firstLine, f.startLine]), [[1, 2], [8, 8], [9, 10]]);
  assert.equal({}.turnbloatTestMarker, undefined);
  assertTotals(r);
});

test('unavailable, excessive or unsafe call inputs do not manufacture duplicates', async () => {
  const deep = '['.repeat(100) + ']'.repeat(100);
  const r = await rows(call(undefined), call(undefined), call(deep), call(deep),
    call('{"n":9007199254740992}'), call('{"n":9007199254740993}'));
  assert.equal(r.toolCalls, 6);
  assert.equal(r.unmatchedCalls, 6);
  assert.equal(r.repeatedCalls, 0);
  assert.deepEqual(r.warnings, ['partial_arguments']);
});

test('Claude tool sets separate identically named tools and impossible dates do not count as timestamps', async () => {
  const entries = ['a', 'b', 'b'].map(toolset_name => ({ ...use({}), toolset_name }));
  const r = await rows(
    claude('assistant', entries), cp('2026-02-31T00:00:00Z'), cp('2026-02-28T24:00:00Z')
  );
  assert.equal(r.toolCalls, 3);
  assert.equal(r.repeatedCalls, 1);
  assert.equal(r.timedRecords, 0);
});

test('checkpoint notices and Claude summaries do not duplicate primary markers', async () => {
  const r = await rows(cp(), codex('event_msg', { type: 'context_compacted' }),
    item('compaction', { encrypted_content: 'ignored' }),
    { type: 'system', subtype: 'compact_boundary' },
    { ...claude('user', 'summary'), isCompactSummary: true });
  assert.equal(r.compactions, 2);
  assert.equal(r.compactionNotices, 3);
  assert.equal(r.compactClusters, 0);
  assert.equal(r.timedRecords, 0);
  assertTotals(r);
});

test('clusters join over <=20 lines or <=120s and never infer time from missing, reversed or invalid timestamps', async () => {
  const gap = n => Array.from({ length: n }, () => codex('turn_context', {}));
  const r = await rows(
    cp('2026-01-01T00:00:00Z'), ...gap(20), cp('2026-01-01T01:02:00+01:00'),
    ...gap(20), cp('2026-01-01T00:04:01Z'), ...gap(19), cp('2026-01-01T00:01:00Z'),
    ...gap(20), cp('not a date'), ...gap(20), cp()
  );
  assert.equal(r.timedRecords, 4);
  assert.equal(r.compactClusters, 2);
  assert.deepEqual(ofKind(r, 'compact_cluster').map(f => [f.startLine, f.endLine, f.durationMs]),
    [[1, 22, 120000], [43, 63, null]]);
  assert.deepEqual(ofKind(r, 'compaction').map(f => f.gapMs), [null, 120000, 121000, null, null, null]);
  assertTotals(r);
});

test('shape limits flag deep or very wide records while preserving later valid rows', async () => {
  const nested = '['.repeat(limits.maxDepth + 1) + ']'.repeat(limits.maxDepth + 1);
  const wide = '[' + '0,'.repeat(limits.structureItems) + '0]';
  const r = await scan(nested + '\n' + wide + '\n' + asLine(claude('user', '['.repeat(200000))));
  assert.equal(r.skipped, 2);
  assert.equal(r.recognized, 1);
  assert.ok(r.warnings.includes('complex_record'));
  assert.ok(r.warnings.includes('skipped'));
  assertTotals(r);
});

test('history, timeline and evidence stay bounded; late giant events survive truncation', async () => {
  const n = limits.history + 5;
  let text = '';
  for (let i = 0; i < n; i++) text += asLine(call(JSON.stringify({ i })));
  text += asLine(call('{"i":0}')) + asLine(call(JSON.stringify({ i: n - 1 })));
  text += 'bad\n'.repeat(950);
  text += asLine(item('function_call_output', { output: 'z'.repeat(80000) }));
  const r = await scan(text);
  assert.equal(r.toolCalls, n + 2);
  assert.equal(r.repeatedCalls, 1);
  assert.equal(r.malformed, 950);
  assert.equal(r.totalFindings, 952);
  assert.equal(r.findings.length, limits.findings);
  assert.equal(ofKind(r, 'large_tool_output')[0].startLine, r.lines);
  assert.ok(r.warnings.includes('bounded_history'));
  assert.ok(r.warnings.includes('truncated_findings'));
  assertTotals(r);
});

test('synthetic data recomputes identically in browser classic script and CommonJS without network or DOM', async () => {
  const read = path => fs.readFileSync(require.resolve(path), 'utf8');
  const sandbox = vm.createContext({
    crypto: globalThis.crypto, TextEncoder, TextDecoder, btoa,
    fetch: () => assert.fail('Unexpected network access'),
    XMLHttpRequest: class { constructor() { assert.fail('Unexpected network access'); } },
  });
  vm.runInContext(read('../lib/analyzer'), sandbox);
  vm.runInContext(read('../examples/samples'), sandbox);
  const reports = [];
  for (const name of ['codex', 'claude']) {
    const text = samples[name]();
    assert.equal(sandbox.TurnbloatSamples[name](), text);
    const local = await scan(text);
    const browser = await sandbox.Turnbloat.analyze(split(Buffer.from(text), 7717));
    assert.deepEqual(JSON.parse(JSON.stringify(browser)), local);
    assert.deepEqual(local.warnings, []);
    assertTotals(local);
    reports.push(local);
  }
  const { a, b, delta } = compare(...reports);
  assert.deepEqual([a.lines, a.bytes, a.compactions, a.compactClusters, a.repeatedCalls, a.largeToolOutputs],
    [112, 1130611, 6, 1, 5, 2]);
  assert.deepEqual([a.repeatedMediaBytes, a.compactionRepeatedMediaBytes], [376068, 333340]);
  assert.deepEqual([b.lines, b.bytes, b.compactions, b.repeatedCalls, b.repeatedMediaBytes], [96, 157247, 1, 0, 0]);
  assert.equal(delta.bytes, -973364);
  assert.equal(delta.repeatedMediaBytes, -376068);
  assert.equal(delta.repeatedCalls, -5);
  for (const [field, value] of Object.entries(delta)) assert.equal(value, b[field] - a[field]);
});

test('no content, identifiers, original timestamps, fingerprints or exception details leave the analyzer', async () => {
  const secret = 'sensitive-marker-<script>alert(1)</script>';
  const base64 = Buffer.from(secret).toString('base64');
  const input = { type: 'assistant', uuid: secret, sessionId: secret, cwd: secret,
    timestamp: '2026-04-02T09:30:02Z', message: { content: [
      { type: 'tool_use', name: secret, input: { [secret]: secret } }, image(base64),
    ] } };
  const r = await scan(asLine(input).repeat(2) + asLine({ type: secret }) + '{"error":"' + secret);
  const json = JSON.stringify(compare(r, r));
  assert.equal(r.repeatedMediaCount, 1);
  assert.equal(r.repeatedCalls, 1);
  for (const value of [secret, base64, input.timestamp, 'sensitive-marker', 'script>', 'uuid', 'sessionId',
    'fingerprint', 'hash', 'cwd', 'arguments', 'filename']) assert.ok(!json.includes(value));
  assertTotals(r);
});

test('progress follows source bytes; cancellation closes an async iterator and omits the abort reason', async () => {
  const progress = [];
  const controller = new AbortController();
  let closed = false;
  async function* input() {
    try { yield Buffer.alloc(1024 * 1024, 65); }
    finally { closed = true; }
  }
  await assert.rejects(analyze(input(), { signal: controller.signal, onProgress(n) {
    progress.push(n);
    if (progress.length === 2) controller.abort('private-input');
  } }), error => error.name === 'AbortError' && !error.message.includes('private-input'));
  assert.equal(closed, true);
  assert.ok(progress[1] > progress[0] && progress[1] < 1024 * 1024);
  await assert.rejects(analyze([], { signal: controller.signal }), { name: 'AbortError' });
  await assert.rejects(analyze(['string instead of bytes']), TypeError);
});
