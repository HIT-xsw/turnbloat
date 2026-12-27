'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { analyze, limits } = require('../lib/analyzer');

const MiB = 1024 * 1024;
const slab = 64 * 1024;
const audioStart = '{"type":"input_audio","audio_url":"data:audio/wav;base64,';
const outputStart = '{"type":"custom_tool_call_output","output":[';
const cpStart = '{"type":"compacted","payload":{"replacement_history":[' + outputStart;
const cpEnd = ']}]}}\r\n';
const next = '{"type":"turn_context","payload":{}}\n';

function* fill(count, byte = 65, width = slab) {
  const block = Buffer.alloc(width, byte);
  while (count > 0) {
    yield block.subarray(0, Math.min(count, width));
    count -= width;
  }
}

test('two 100 MiB single-line checkpoints streamed with different widths, exact media repeats and bounded working set', async t => {
  const size = 100 * MiB;
  function* input() {
    for (const width of [slab, 49999]) {
      yield Buffer.from(cpStart + audioStart);
      yield* fill(size, 65, width);
      yield Buffer.from('"}' + cpEnd);
    }
  }
  let progress = 0;
  const r = await analyze(input(), { onProgress: n => { assert.ok(n > progress); progress = n; } });
  const lineBytes = Buffer.byteLength(cpStart + audioStart + '"}' + cpEnd) + size;
  assert.equal(r.bytes, lineBytes * 2);
  assert.equal(progress, r.bytes);
  assert.equal(r.largestLineBytes, lineBytes);
  assert.equal(r.recognized, 2);
  assert.equal(r.compactions, 2);
  assert.equal(r.compactClusters, 1);
  assert.equal(r.compactionMediaBytes, size * 2);
  assert.equal(r.compactionRepeatedMediaBytes, size);
  assert.equal(r.repeatedMediaCount, 1);
  assert.equal(r.mediaCount, 2);
  assert.equal(r.projected, 2);
  assert.deepEqual(r.warnings, ['projected']);
  assert.ok(JSON.stringify(r).length < 4000);
  t.diagnostic('2 × 100 MiB payloads, ' + r.bytes + ' source bytes. Process peak RSS so far ' +
    process.resourceUsage().maxRSS + ' KiB. This includes the Node.js runtime.');
});

test('many media items per checkpoint match a nonprojected result, independently of data URL spacing', async () => {
  const count = 165, size = 192 * 1024;
  function* input() {
    yield Buffer.from('{"type":"response_item","payload":' + outputStart + audioStart);
    yield* fill(size);
    yield Buffer.from('"}]}}\n' + cpStart);
    for (let i = 0; i < count; i++) {
      yield Buffer.from((i ? ',' : '') + audioStart + ' \\t ');
      yield* fill(size);
      yield Buffer.from('"}');
    }
    yield Buffer.from(cpEnd);
  }
  const r = await analyze(input());
  assert.equal(r.compactions, 1);
  assert.equal(r.repeatedMediaCount, count);
  assert.equal(r.compactionRepeatedMediaBytes, size * count);
  assert.equal(r.compactionMediaBytes, 32440320);
  assert.equal(r.toolOutputs, 1);
  assert.equal(r.largeToolOutputs, 1);
  assert.equal(r.projected, 1);
  assert.equal(r.totalFindings, count + 2);
  assert.ok(r.warnings.includes('truncated_findings'));
  assert.equal(r.findings.length, limits.findings);
  assert.ok(r.findings.filter(f => f.kind === 'repeated_media').every(f => f.firstLine === 1));
});

test('projection handles split JSON Unicode escapes, UTF-8 characters and quoted structural text', async () => {
  const start = '\ufeff' + cpStart + audioStart;
  const size = 9 * MiB;
  const pad = slab - Buffer.byteLength(start) - 1;
  function* input() {
    yield Buffer.from(start);
    yield* fill(pad);
    yield Buffer.from('\\u0041');
    yield* fill(size - pad - 1);
    yield Buffer.from('"},{"type":"input_text","text":"');
    const offset = Buffer.byteLength(start) + size + 5 + Buffer.byteLength('"},{"type":"input_text","text":"');
    yield* fill(slab - (offset % slab) - 1, 46);
    yield Buffer.from('🔧\\"[]{}\\\\資料"}' + cpEnd + next);
  }
  const r = await analyze(input());
  assert.equal(r.lines, 2);
  assert.equal(r.recognized, 2);
  assert.equal(r.compactionMediaBytes, size);
  assert.equal(r.compactions, 1);
  assert.deepEqual(r.warnings, ['projected']);
});

test('bad escapes, invalid UTF-8, oversized skeletons and incomplete strings do not contaminate following lines', async () => {
  function* input() {
    const start = Buffer.from(cpStart + audioStart);
    for (const tail of [Buffer.from('\\q"}' + cpEnd), Buffer.from([0xff, 10]), Buffer.from('\n')]) {
      yield start;
      yield* fill(limits.structureBytes);
      yield tail;
    }
    yield* fill(limits.structureBytes + 1000, 32);
    yield Buffer.from('{}\n' + next);
  }
  const r = await analyze(input());
  assert.equal(r.lines, 5);
  assert.equal(r.malformed, 3);
  assert.equal(r.invalidUtf8, 1);
  assert.equal(r.skipped, 1);
  assert.equal(r.recognized, 1);
  assert.equal(r.mediaBytes, 0);
  assert.equal(r.compactions, 0);
  assert.deepEqual(r.findings.map(f => f.reason), ['invalid_json', 'invalid_utf8', 'invalid_json', 'oversized']);
});

test('projected tool inputs are counted but excluded from repeat comparison; no marker escapes', async () => {
  function* input() {
    for (let i = 0; i < 2; i++) {
      yield Buffer.from('{"type":"response_item","payload":{"type":"custom_tool_call","name":"private","input":"');
      yield* fill(limits.structureBytes + 1, 46);
      yield Buffer.from('"}}\n');
    }
  }
  const r = await analyze(input());
  assert.equal(r.projected, 2);
  assert.equal(r.toolCalls, 2);
  assert.equal(r.unmatchedCalls, 2);
  assert.equal(r.repeatedCalls, 0);
  assert.ok(r.warnings.includes('partial_arguments'));
  assert.ok(!JSON.stringify(r).includes('private'));
  assert.ok(!JSON.stringify(r).includes('@'));
});

test('projected Claude metadata and large invalid data URLs follow the same rules as ordinary rows', async () => {
  const size = 5 * MiB;
  function* input() {
    yield Buffer.from('{"type":"user","message":{"content":[{"type":"tool_result","content":[' +
      '{"type":"image","source":{"type":"base64","data":"');
    yield* fill(size, 65, 49891);
    yield Buffer.from('"}}]}]},"toolUseResult":{"type":"image","file":{"base64":"');
    yield* fill(size, 65, 31231);
    yield Buffer.from('"}}}\n{"type":"user","message":{"content":[{"type":"image","image_url":"data:image/png;base64');
    yield* fill(9 * MiB, 65);
    yield Buffer.from('"}]}}\n');
  }
  const r = await analyze(input());
  assert.equal(r.projected, 2);
  assert.equal(r.toolOutputs, 1);
  assert.equal(r.largeToolOutputs, 1);
  assert.equal(r.mediaBytes, 2 * size);
  assert.equal(r.repeatedMediaBytes, size);
  assert.equal(r.invalidMedia, 1);
  assert.equal(r.externalMedia, 0);
  assert.deepEqual(r.warnings, ['projected', 'invalid_media']);
});
