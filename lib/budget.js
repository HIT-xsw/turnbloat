'use strict';

const { constants } = require('node:fs');
const { lstat, open } = require('node:fs/promises');

const metrics = new Set([
  'bytes', 'lines', 'compactions', 'compactClusters', 'compactionBytes',
  'compactionRepeatedMediaBytes', 'toolCalls', 'repeatedCalls', 'toolOutputs',
  'largeToolOutputs', 'toolOutputBytes', 'mediaCount', 'mediaBytes',
  'repeatedMediaCount', 'repeatedMediaBytes',
]);

class BudgetError extends Error {
  constructor() {
    super('Invalid budget. Use a regular UTF-8 file up to 32 KiB. See examples/budget.json. Growth requires two inputs.');
  }
}

function parseBudget(text, pair) {
  try {
    // The grammar permits only objects and decimal integers. Counting object
    // members also catches duplicate keys that plain JSON.parse would replace.
    let members = 0;
    const config = JSON.parse(text, (_, value, context) => {
      if (typeof value === 'number' && Number.isSafeInteger(value) && /^-?[0-9]+$/.test(context.source)) return value;
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new BudgetError();
      members += Object.keys(value).length;
      return value;
    });
    if (members !== (text.match(/"(?:[^"\\]|\\.)*"\s*:/g) ?? []).length ||
        config.version !== 1 || Object.keys(config).some(k => !['version', 'max', 'growth'].includes(k))) throw new BudgetError();
    const rules = [];
    for (const target of ['max', 'growth']) {
      if (!Object.hasOwn(config, target)) continue;
      const values = config[target];
      if ((target === 'growth' && !pair) || !Object.keys(values).length) throw new BudgetError();
      for (const [metric, limit] of Object.entries(values)) {
        if (!metrics.has(metric) || !Number.isSafeInteger(limit) || (target === 'max' && limit < 0)) throw new BudgetError();
        rules.push({ target, metric, limit });
      }
    }
    if (!rules.length) throw new BudgetError();
    return rules;
  } catch {
    throw new BudgetError();
  }
}

async function readBudget(path, pair) {
  const max = 32 * 1024;
  try {
    const first = await lstat(path);
    if (!first.isFile() || first.size > max) throw new BudgetError();
    const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > max || stat.dev !== first.dev || stat.ino !== first.ino) throw new BudgetError();
      const data = Buffer.alloc(max + 1);
      let offset = 0;
      while (offset < data.length) {
        const { bytesRead } = await file.read(data, offset, data.length - offset);
        if (!bytesRead) break;
        offset += bytesRead;
      }
      if (offset !== stat.size) throw new BudgetError();
      return parseBudget(new TextDecoder('utf-8', { fatal: true }).decode(data.subarray(0, offset)), pair);
    } finally {
      await file.close();
    }
  } catch {
    throw new BudgetError();
  }
}

function evaluateBudget(rules, report) {
  const reports = report.b ? [report.a, report.b] : [report];
  const incomplete = reports.some(r => !r.recognized || r.warnings.length);
  const checks = rules.map(rule => {
    const source = rule.target === 'growth' ? report.delta : (report.b ?? report);
    const actual = source[rule.metric];
    if (!Number.isSafeInteger(actual)) throw new BudgetError();
    return { ...rule, actual, exceeded: actual > rule.limit };
  });
  const status = incomplete ? 'incomplete' : checks.some(c => c.exceeded) ? 'exceeded' : 'pass';
  return { status, checks };
}

module.exports = { BudgetError, parseBudget, readBudget, evaluateBudget };
