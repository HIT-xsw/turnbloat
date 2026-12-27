#!/usr/bin/env node
'use strict';

const { createReadStream } = require('node:fs');
const { stat } = require('node:fs/promises');
const { analyze, compare, limits } = require('../lib/analyzer');
const { version } = require('../package.json');
const samples = require('../examples/samples');
const { BudgetError, readBudget, evaluateBudget } = require('../lib/budget');

const help = `Turnbloat ${version}  ·  offline JSONL inspection

  turnbloat [--json] [--strict] [--budget RULES.json] [--] FILE [FILE]
  turnbloat [--json] [--strict] [--budget RULES.json] --sample codex|claude|both

Use - for standard input, at most once. Only explicitly selected files are read.
Two files are compared in order. A is the first file, B the second, delta is B − A.
  --json      Write the report, or { version, a, b, delta }, to standard output.
  --strict    Exit 1 on any coverage warning, including projected large records.
  --budget    Check maxima on the final input and optional growth B − A.
              Implies --strict. A warning makes the budget incomplete.
  --sample    Generate synthetic regression records in memory.
  --          Treat remaining arguments as paths, even when starting with -.
  -h, --help  Show this help.
  -v, --version

Examples
  node bin/turnbloat.js --sample both
  node bin/turnbloat.js --json first.jsonl second.jsonl
  node bin/turnbloat.js --budget examples/regression.json --sample both
  node examples/samples.js codex | node bin/turnbloat.js -

Exit 0 on recognized input, 1 for no recognized rows, strict warnings or budget breaches,
2 for usage or input errors. Reports contain local byte and line counts,
not prompts, file names, tool names, arguments, timestamps or media.
`;

const guidance = Object.freeze({
  empty: 'No nonblank lines. Select a nonempty UTF-8 JSONL file.',
  unrecognized: 'No supported records. Check for a Codex rollout or Claude Code transcript.',
  invalid_utf8: 'Some lines are not valid UTF-8. Check the source encoding.',
  invalid_media: 'Malformed inline Base64 payloads were excluded.',
  external_media: 'External media were not opened. Referenced placeholders are excluded from inline payloads.',
  malformed: 'Invalid UTF-8 or JSON lines were excluded. Check for truncation or multiline JSON.',
  skipped: 'Some records exceeded structure limits and contribute only line and byte counts.',
  complex_record: 'Nesting, structure or projected string count exceeded the safety budget.',
  unknown: 'Some JSON values lack a supported event envelope. Their contents were excluded.',
  unknown_content: 'Unsupported message blocks were excluded. Other known blocks on those lines were still analyzed.',
  mixed: 'Both formats occur in this input. Compare distinct transcripts separately.',
  projected: 'Oversized records used streamed string projection. Supported media are still measured.',
  partial_arguments: 'Some arguments were invalid, hidden, projected or numerically unsafe. Those calls were not compared.',
  bounded_history: 'History filled. Repeats older than the retained entries may be missed.',
  truncated_findings: 'Only priority findings are shown. Summary counters still cover all scanned lines.',
});

class UsageError extends Error {}

function parseArgs(argv) {
  const options = { paths: [], sample: null, json: false, strict: false };
  let positional = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (positional || arg === '-' || !arg.startsWith('-')) options.paths.push(arg);
    else if (arg === '--') positional = true;
    else if (arg === '-h' || arg === '--help') return { help: true };
    else if (arg === '-v' || arg === '--version') return { version: true };
    else if (arg === '--strict') options.strict = true;
    else if (arg === '--json') options.json = true;
    else if (arg === '--budget' && !options.budget) {
      options.budget = argv[++i];
      if (!options.budget || options.budget.startsWith('-')) throw new UsageError();
      options.strict = true;
    }
    else if (arg === '--sample' && !options.sample) {
      const sample = argv[++i];
      if (!['codex', 'claude', 'both'].includes(sample)) throw new UsageError();
      options.sample = sample;
    } else throw new UsageError();
  }
  if ((options.sample && options.paths.length) ||
      (!options.sample && (options.paths.length < 1 || options.paths.length > 2)) ||
      options.paths.filter(x => x === '-').length > 1) throw new UsageError();
  return options;
}

function lineRange(f) {
  return f.startLine === f.endLine ? 'L' + f.startLine : 'L' + f.startLine + '–' + f.endLine;
}

function evidence(f) {
  const pieces = [lineRange(f), f.kind];
  if (f.kind === 'repeated_media') pieces.push(f.bytes + ' B extra payload');
  else if (f.kind === 'compact_cluster') pieces.push(f.count + ' markers, ' + f.bytes + ' B in marker rows');
  else pieces.push(f.bytes + ' B row');
  if (f.firstLine) pieces.push('first seen L' + f.firstLine + ', group ' + f.groupId);
  if (f.repeatedMediaBytes) pieces.push(f.repeatedMediaBytes + ' B repeated media');
  if (f.reason) pieces.push(f.reason);
  return '  ' + pieces.join('  ');
}

function summary(r, label) {
  const lines = [
    label + '  ·  ' + r.format + '  ·  ' + r.bytes + ' B, ' + r.lines + ' lines',
    '  Coverage       ' + r.recognized + ' recognized, ' + r.unknown + ' unknown, ' + r.blank + ' blank, ' +
      r.malformed + ' malformed, ' + r.skipped + ' skipped, ' + r.projected + ' projected',
    '  Inline media   ' + r.mediaBytes + ' B in ' + r.mediaCount + ' payloads, ' +
      r.repeatedMediaBytes + ' B across ' + r.repeatedMediaCount + ' extra copies',
    '  Checkpoints    ' + r.compactions + ' markers in ' + r.compactionBytes + ' B, ' +
      r.compactClusters + ' dense groups, ' + r.compactionRepeatedMediaBytes + ' B repeated media in marker rows',
    '  Tools          ' + r.toolCalls + ' calls, ' + r.repeatedCalls + ' repeats, ' +
      r.toolOutputs + ' result rows in ' + r.toolOutputBytes + ' B, ' + r.largeToolOutputs + ' large',
  ];
  if (r.compactionNotices) lines.push('  Notices        ' + r.compactionNotices + ' (separate compaction notices or summaries)');
  if (r.externalMedia || r.invalidMedia || r.unknownBlocks || r.unmatchedCalls) {
    lines.push('  Excluded       media references ' + r.externalMedia + ', invalid payloads ' + r.invalidMedia +
      ', unsupported blocks ' + r.unknownBlocks + ', calls not compared ' + r.unmatchedCalls);
  }
  if (r.totalFindings) {
    lines.push('  Evidence       ' + r.findings.length + ' / ' + r.totalFindings);
    lines.push(...r.findings.map(evidence));
  }
  for (const warning of r.warnings) lines.push('  ! ' + warning + '  ' + guidance[warning]);
  return lines.join('\n');
}

function human(result, sample) {
  const label = sample ? 'Synthetic ' : '';
  const sections = [summary(result.a ?? result, label + 'A')];
  if (result.b) {
    sections.push(summary(result.b, label + 'B'));
    const diff = key => (result.delta[key] > 0 ? '+' : '') + result.delta[key];
    sections.push('B − A  ·  ' + diff('bytes') + ' B total, ' + diff('repeatedMediaBytes') +
      ' B extra media, ' + diff('compactions') + ' markers, ' + diff('repeatedCalls') +
      ' repeated calls, ' + diff('toolOutputBytes') + ' B result rows');
  }
  sections.push('Dense groups join neighboring markers within ' + limits.clusterLines +
    ' lines or ' + limits.clusterMs / 1000 + ' s. Large result rows start at ' + limits.largeToolBytes +
    ' B.\nRow totals include delimiters and can overlap media counts. Base64 payloads exclude headers and whitespace.\n' +
    'These measurements cannot establish triggers, billing, network use or token cost.');
  if (result.budget) {
    sections.push('Budget  ' + result.budget.status + '  (max = final input, growth = B − A)\n' +
      result.budget.checks.map(c => '  ' + c.target + '.' + c.metric + '  ' + c.actual +
        (c.exceeded ? ' > ' : ' <= ') + c.limit).join('\n'));
  }
  return sections.join('\n\n');
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) return process.stdout.write(help);
  if (options.version) return process.stdout.write(version + '\n');
  const inputs = options.sample ? (options.sample === 'both' ? ['codex', 'claude'] : [options.sample]) : options.paths;
  const rules = options.budget && await readBudget(options.budget, inputs.length === 2);
  const reports = [];
  for (const input of inputs) {
    let source;
    if (options.sample) source = [Buffer.from(samples[input]())];
    else if (input === '-') source = process.stdin;
    else {
      if (!(await stat(input)).isFile()) throw new Error();
      source = createReadStream(input);
    }
    reports.push(await analyze(source));
  }
  const result = reports.length === 1 ? reports[0] : compare(...reports);
  if (rules) {
    result.budget = evaluateBudget(rules, result);
    if (result.budget.status !== 'pass') process.exitCode = 1;
  }
  process.stdout.write((options.json ? JSON.stringify(result) : human(result, options.sample)) + '\n');
  if (reports.some(r => !r.recognized || (options.strict && r.warnings.length))) process.exitCode = 1;
}

process.stdout.on('error', error => {
  if (error.code !== 'EPIPE') process.exitCode = 2;
});

main().catch(error => {
  // OS errors include local paths. Deliberately never print the original error.
  process.stderr.write(error instanceof BudgetError ? error.message + '\n' : error instanceof UsageError ?
    'Invalid arguments. Run turnbloat --help for usage.\n' :
    'Could not analyze input. Check the selected files, read access and Node.js 22+ runtime.\n');
  process.exitCode = 2;
});
