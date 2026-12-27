'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const samples = require('../examples/samples');
const { analyze, compare } = require('../lib/analyzer');

const cli = require.resolve('../bin/turnbloat');
const run = (args, input = '', cwd = __dirname) =>
  spawnSync(process.execPath, [cli, ...args], { cwd, input, encoding: 'utf8', timeout: 15000 });
const valid = '{"type":"session_meta","payload":{"id":"private-demo-id"}}\n';

test('CLI usage errors are distinct from coverage warnings and never echo arguments', () => {
  for (const args of [[], ['--private-demo-id'], ['-', '-'], ['a', 'b', 'c'], ['--sample', 'codex', 'file'],
    ['--sample', 'constructor'], ['--sample'], ['--sample', 'claude', '--sample', 'codex']]) {
    const r = run(args);
    assert.equal(r.status, 2);
    assert.equal(r.stdout, '');
    assert.match(r.stderr, /--help/);
    assert.doesNotMatch(r.stderr, /private-demo-id|constructor/);
  }
  const help = run(['--help']);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--sample/);
  assert.equal(run(['--version']).stdout.trim(), require('../package.json').version);
});

test('stdin must be explicitly selected; default and strict exit statuses match coverage', () => {
  assert.equal(run([], valid).status, 2);
  const content = valid + '{"type":"unknown-row"}\n{"cut":';
  const regular = run(['--json', '-'], content);
  assert.equal(regular.status, 0);
  assert.equal(regular.stderr, '');
  assert.equal(JSON.parse(regular.stdout).malformed, 1);
  assert.equal(JSON.parse(regular.stdout).unknown, 1);
  const strict = run(['-', '--strict'], content);
  assert.equal(strict.status, 1);
  assert.match(strict.stdout, /malformed/);
  assert.doesNotMatch(strict.stdout, /private-demo-id|unknown-row/);
  const unsupported = run(['-'], '{"type":"unhandled"}\n');
  assert.equal(unsupported.status, 1);
  assert.match(unsupported.stdout, /No supported records/);
  const empty = run(['-']);
  assert.equal(empty.status, 1);
  assert.match(empty.stdout, /No nonblank lines/);
});

test('a path with spaces, Unicode and leading dash is read without changing it or exporting the name', async t => {
  const dir = fs.mkdtempSync(path.join(__dirname, '.turnbloat-'));
  const name = '-私密 空格-private-demo-id.jsonl';
  const file = path.join(dir, name);
  t.after(() => {
    if (fs.existsSync(file)) fs.unlinkSync(file);
    fs.rmdirSync(dir);
  });
  fs.writeFileSync(file, valid, { flag: 'wx' });
  const content = samples.claude();
  const r = run(['--json', '--', name, '-'], content, dir);
  assert.equal(r.status, 0);
  assert.equal(r.stderr, '');
  assert.deepEqual(JSON.parse(r.stdout),
    compare(await analyze([Buffer.from(valid)]), await analyze([Buffer.from(content)])));
  assert.doesNotMatch(r.stdout, /私密|private-demo-id|\.jsonl/);
  assert.equal(fs.readFileSync(file, 'utf8'), valid);
  assert.deepEqual(fs.readdirSync(dir), [name]);
});

test('input failures redact paths, suppress partial reports and do not analyze directories', () => {
  const missing = run(['--json', '-', './private-demo-id-missing.jsonl'], valid);
  assert.equal(missing.status, 2);
  assert.equal(missing.stdout, '');
  assert.doesNotMatch(missing.stderr, /private-demo-id|ENOENT|\.jsonl/);
  assert.equal(run(['.']).status, 2);
});

test('strict mode explains referenced media, partial arguments and unsupported content without identifiers', () => {
  const input = [
    { type: 'response_item', payload: { type: 'message', content: [
      { type: 'input_image', image_url: 'data:image/png;base64,QUJD' }, { type: 'private-demo-id-block' },
    ] }, images: [{ pointer: '/payload/content/0/image_url', digest: 'private-demo-id' }] },
    { type: 'response_item', payload: { type: 'function_call', name: 'private-demo-id', arguments: '{"cut":' } },
    { type: 'event_msg', payload: { type: 'item_completed', item: { type: 'ContextCompaction' } } },
  ].map(row => JSON.stringify(row)).join('\n');
  const human = run(['--strict', '-'], input);
  assert.equal(human.status, 1);
  assert.match(human.stdout, /unknown_content/);
  assert.match(human.stdout, /external_media/);
  assert.match(human.stdout, /partial_arguments/);
  assert.match(human.stdout, /Notices\s+1 \(separate compaction/);
  assert.doesNotMatch(human.stdout + human.stderr, /private-demo-id|QUJD|undefined|\/payload\//);
  const json = run(['--strict', '--json', '-'], input);
  assert.equal(json.status, 1);
  const r = JSON.parse(json.stdout);
  assert.deepEqual([r.mediaBytes, r.externalMedia, r.unmatchedCalls, r.unknownBlocks], [0, 1, 1, 1]);
});

test('sample CLI results use the exported engine and the same synthetic inputs', async () => {
  const reports = [];
  for (const name of ['codex', 'claude']) {
    const expected = await analyze([Buffer.from(samples[name]())]);
    reports.push(expected);
    const r = run(['--sample', name, '--json', '--strict']);
    assert.equal(r.status, 0);
    assert.equal(r.stderr, '');
    assert.deepEqual(JSON.parse(r.stdout), expected);
  }
  const pair = run(['--json', '--sample', 'both']);
  assert.deepEqual(JSON.parse(pair.stdout), compare(...reports));
  const text = run(['--sample', 'both']);
  assert.equal(text.status, 0);
  assert.match(text.stdout, /L23–67\s+compact_cluster/);
  assert.match(text.stdout, /-376068 B extra media/);
  assert.doesNotMatch(text.stdout, /inspect_tone|data:audio|synthetic-demo-id|arguments/);
});
