'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { join } = require('node:path');
const { parseBudget, evaluateBudget, BudgetError } = require('../lib/budget');

const run = (args, input) => spawnSync(process.execPath, ['bin/turnbloat.js', ...args], {
  cwd: join(__dirname, '..'), encoding: 'utf8', input, windowsHide: true,
});
const example = ['--budget', 'examples/budget.json'];
const pair = ['--budget', 'examples/regression.json'];

test('reject unknown or duplicate keys, lossy thresholds and ambiguous budget files', () => {
  for (const text of [
    '{}', '0', '{"version":1,"max":{"bytes":-1}}', '{"version":1,"max":0}',
    '{"version":1,"max":{"bytes":3},"extra":2}', '{"version":1,"max":{"__proto__":3}}',
    '{"version":1,"max":{"lines":9007199254740993}}', '{"version":1,"max":{"bytes":4.00000000000000001}}',
    '{"version":1,"max":{"bytes":2,"b\\u0079tes":4}}', '{"version":1,"growth":{"lines":1}}',
    '{"version":1,"max":{"bytes":1},"max":{"lines":5}}', '{"version":1,"max":{"bytes":[]}}',
  ]) assert.throws(() => parseBudget(text, false), BudgetError);
});

test('final maxima and signed growth are inclusive with independent checks', () => {
  const rules = parseBudget('{"version":1,"max":{"bytes":8},"growth":{"bytes":-2}}', true);
  const a = { recognized: 1, warnings: [], bytes: 10 };
  const values = bytes => evaluateBudget(rules, { a, b: { ...a, bytes }, delta: { bytes: bytes - a.bytes } });
  assert.equal(values(8).status, 'pass');
  assert.equal(values(9).status, 'exceeded');
  assert.deepEqual(values(9).checks.map(c => c.actual), [9, -1]);
});

test('check real example files and preserve JSON when a budget is absent', () => {
  const codex = run([...example, '--sample', 'codex', '--json']);
  assert.equal(codex.status, 1);
  assert.equal(JSON.parse(codex.stdout).budget.status, 'exceeded');
  const both = run([...pair, '--sample', 'both', '--json']);
  assert.equal(both.status, 0, both.stderr);
  const report = JSON.parse(both.stdout);
  assert.equal(report.budget.status, 'pass');
  assert.equal(report.budget.checks[1].actual, report.delta.repeatedMediaBytes);
  const only = run(['--sample', 'claude', '--json']);
  assert.equal('budget' in JSON.parse(only.stdout), false);
  assert.match(run([...pair, '--sample', 'both']).stdout, /Budget  pass/);
});

test('malformed input cannot pass a budget and errors do not repeat a path', () => {
  const malformed = run([...example, '--json', '-'], '{"type":"session_meta","payload":{}}\ninvalid\n');
  assert.equal(malformed.status, 1);
  assert.equal(JSON.parse(malformed.stdout).budget.status, 'incomplete');
  for (const options of [pair, ['--budget', 'private-name-9320.json'], ['--budget', 'examples'], [...example, ...pair]]) {
    const result = run([...options, '--sample', 'codex']);
    assert.equal(result.status, 2);
    assert.doesNotMatch(result.stderr, /private-name-9320/);
    assert.equal(result.stdout, '');
  }
});
