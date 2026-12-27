'use strict';

// Small independently generated protocol shapes. No session discovery or replay.
const test = require('node:test');
const assert = require('node:assert/strict');
const { analyze, limits } = require('../lib/analyzer');

const codex = (type, payload) => ({ type, payload });
const response = (type, fields) => codex('response_item', { type, ...fields });
const event = (type, fields) => codex('event_msg', { type, ...fields });
const done = item => event('item_completed', { item });
const start = item => event('item_started', { item });
const call = (args, fields) => response('function_call', { name: 'inspect', arguments: args, ...fields });
const claude = (type, ...content) => ({ type, message: { role: type, content } });
const result = (...content) => ({ type: 'tool_result', tool_use_id: 'test', content });
const image = data => ({ type: 'image', source: { type: 'base64', media_type: 'image/png', data } });
const data = 'QUJD'.repeat(1024);
const url = 'data:image/png;base64,' + data;
const wav = 'data:audio/wav;base64,' + data;
const serialize = rows => rows.map(r => typeof r === 'string' ? r : JSON.stringify(r)).join('\r\n') + '\r\n';

async function scan(...rows) {
  const bytes = Buffer.from(serialize(rows));
  const report = await analyze([bytes.subarray(0, 3), bytes.subarray(3, 77), bytes.subarray(77)]);
  assert.equal(report.bytes, bytes.length);
  assert.equal(report.lines, rows.length);
  assert.equal(report.lines, report.records + report.malformed + report.skipped + report.blank);
  assert.equal(report.records, report.recognized + report.unknown);
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE|QUJD|data:image|data:audio|\/payload\/|example\.invalid/);
  return report;
}

test('legacy user audio, typed references and inline model audio count physical copies', async () => {
  const r = await scan(
    event('user_message', { audio: [wav] }),
    response('message', { role: 'user', content: [{ type: 'input_audio', audio_url: wav }] }),
    event('user_message', { audio_references: [{ audio_url: wav }] })
  );
  assert.equal(r.mediaCount, 3);
  assert.equal(r.mediaBytes, 12288);
  assert.equal(r.repeatedMediaBytes, 8192);
  assert.deepEqual(r.findings.map(f => [f.firstLine, f.startLine]), [[1, 2], [1, 3]]);
  assert.deepEqual(r.warnings, []);
});

test('Codex generated image events, extensions and raw items use the same inline matcher', async () => {
  const row = response('image_generation_call', { result: data });
  const r = await scan(
    row, done({ type: 'ImageGeneration', result: data }),
    event('image_generation_end', { result: data }),
    done({ type: 'Extension', kind: 'image_gen.generation', result: data }),
    event('raw_response_item', { item: row.payload })
  );
  assert.equal(r.mediaCount, 5);
  assert.equal(r.repeatedMediaBytes, 4 * data.length);
  assert.deepEqual(r.warnings, []);
});

test('replay originals and prepared images count separately, including guardian snapshots', async () => {
  const live = response('message', { role: 'user', content: [{ type: 'input_image', image_url: url }] });
  live.metadata = { image_replay_sources: [{ prepared_url_digest: [1, 2],
    original_data_url: 'data:application/octet-stream;base64,' + data }] };
  const checkpoint = codex('compacted', { replacement_history: [live.payload, call('{}').payload],
    replacement_history_metadata: [live.metadata, {}] });
  const r = await scan(live, checkpoint, codex('compacted', {
    guardian_history: [{ item: live.payload, metadata: live.metadata }],
  }));
  assert.equal(r.mediaCount, 6);
  assert.equal(r.repeatedMediaBytes, 5 * data.length);
  assert.equal(r.compactionMediaBytes, 4 * data.length);
  assert.equal(r.compactionRepeatedMediaBytes, r.compactionMediaBytes);
  assert.equal(r.toolCalls, 0);
  assert.deepEqual(r.warnings, []);
});

test('external image pointers mask just their typed slots without following identifiers or counting placeholders', async () => {
  const make = digest => ({
    ...response('message', { role: 'user', content: [
      { type: 'input_image', image_url: url }, { type: 'input_image', image_url: url },
    ] }),
    images: [{ pointer: '/payload/content/0/image_url', digest, prefix: 'data:image/png;base64,' }],
  });
  const r = await scan(make('PRIVATE-A'), make('PRIVATE-B'));
  assert.equal(r.externalMedia, 2);
  assert.equal(r.mediaCount, 2);
  assert.equal(r.repeatedMediaBytes, data.length);
  assert.deepEqual(r.warnings, ['external_media']);
  const snapshot = codex('compacted', { replacement_history: [make('x').payload],
    replacement_history_metadata: [{ image_replay_sources: [{ original_data_url: url }] }] });
  snapshot.images = [
    { pointer: '/payload/replacement_history/0/content/0/image_url', digest: 'PRIVATE-1' },
    { pointer: '/payload/replacement_history/0/content/1/image_url', digest: 'PRIVATE-2' },
    { pointer: '/payload/replacement_history_metadata/0/image_replay_sources/0/original_data_url', digest: 'PRIVATE-3' },
  ];
  const external = await scan(snapshot, snapshot);
  assert.equal(external.externalMedia, 6);
  assert.equal(external.compactionMediaBytes, 0);
  assert.equal(external.repeatedMediaBytes, 0);
  assert.equal(external.bytes, external.compactionBytes);
});

test('opaque file references, image tokens and URLs are reported without opening resources', async () => {
  const r = await scan(
    event('user_message', { file_ids: ['PRIVATE-1'], audio_references: [{ file_id: 'PRIVATE-2' }] }),
    response('message', { content: [
      { type: 'input_audio', file_id: 'PRIVATE-3' }, { type: 'input_image', image_url: 'https://example.invalid/test' },
      { type: 'input_image', image_url: '@codex-rollout-image:PRIVATE-4' },
    ] }),
    event('image_generation_end', { result: '', fileId: 'PRIVATE-5' }),
    done({ type: 'Extension', kind: 'image_gen.generation', fileId: 'PRIVATE-6' })
  );
  assert.equal(r.externalMedia, 7);
  assert.equal(r.mediaCount, 0);
  assert.equal(r.invalidMedia, 0);
  assert.deepEqual(r.warnings, ['external_media']);
});

test('completed result rows include tool results and command output but exclude delivered prompts and starts', async () => {
  const output = 'x'.repeat(limits.largeToolBytes);
  const make = kind => ({ type: 'FunctionCallOutput', kind, output });
  const first = done(make('toolResult'));
  const older = done(make(undefined));
  const command = done({ type: 'CommandExecution', aggregated_output: output });
  const r = await scan(first, older, command, start(make('toolResult')), done(make('delegation')), done(make('automation')));
  assert.equal(r.largeToolOutputs, 3);
  assert.equal(r.toolOutputs, 3);
  assert.equal(r.toolOutputBytes, Buffer.byteLength(serialize([first, older, command])));
  assert.equal(r.toolCalls, 0);
  assert.deepEqual(r.warnings, []);
});

test('MCP and dynamic completions keep namespaces separate; result media are measured even in large rows', async () => {
  const mcp = server => ({ type: 'McpToolCall', server, tool: 'fetch', arguments: { take: 2 },
    result: { content: [{ type: 'image', mimeType: 'image/png', data: 'QUJD'.repeat(18000) }] } });
  const dynamic = { type: 'DynamicToolCall', tool: 'fetch', namespace: 'A', arguments: { take: 2 },
    content_items: [{ type: 'inputImage', imageUrl: url }, { type: 'inputAudio', audioUrl: wav }] };
  const r = await scan(start({ ...mcp('A'), result: null }), done(mcp('A')), done(mcp('B')), done(mcp('A')), done(dynamic));
  assert.equal(r.toolCalls, 4);
  assert.equal(r.repeatedCalls, 1);
  assert.equal(r.toolOutputs, 4);
  assert.equal(r.largeToolOutputs, 3);
  assert.equal(r.mediaBytes, 72000 * 3 + 8192);
  assert.equal(r.repeatedMediaBytes, 72000 * 2 + 4096);
  assert.deepEqual(r.warnings, []);
});

test('historical aliases and paginated completion notices never create checkpoint clusters', async () => {
  const r = await scan(
    response('compaction_summary', { encrypted_content: 'PRIVATE-DATA' }),
    done({ type: 'ContextCompaction' }), start({ type: 'ContextCompaction' }),
    event('context_compacted'), codex('compacted', {})
  );
  assert.equal(r.compactionNotices, 3);
  assert.equal(r.compactions, 1);
  assert.equal(r.compactClusters, 0);
  assert.deepEqual(r.warnings, []);
});

test('Claude Read, Chrome and MCP metadata contain real same-line duplicates', async () => {
  for (const copy of [{ type: 'image', file: { base64: data, type: 'image/png' } },
    { type: 'image', base64: data }, [image(data)]]) {
    const r = await scan({ ...claude('user', result(image(data))), toolUseResult: copy });
    assert.equal(r.mediaBytes, 8192);
    assert.equal(r.repeatedMediaBytes, 4096);
    assert.equal(r.repeatedMediaCount, 1);
    assert.equal(r.findings[0].firstLine, 1);
    assert.equal(r.findings[0].startLine, 1);
    assert.equal(r.toolOutputs, 1);
    assert.equal(r.toolOutputBytes, r.bytes);
    assert.deepEqual(r.warnings, []);
  }
  const ignored = await scan({ ...claude('user', { type: 'text', text: 'hello' }), toolUseResult: { base64: data } });
  assert.equal(ignored.mediaCount, 0);
});

test('Claude server tools can return results in the same assistant row, counted once per row', async () => {
  const search = claude('assistant',
    { type: 'server_tool_use', name: 'web_search', input: { query: 'PRIVATE-Q' } },
    { type: 'web_search_tool_result', content: [{ type: 'web_search_result', encrypted_content: 'x'.repeat(65536) }] },
    { type: 'web_fetch_tool_result', content: { type: 'web_fetch_result',
      content: { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data } } } }
  );
  const r = await scan(search);
  assert.equal(r.toolCalls, 1);
  assert.equal(r.toolOutputs, 1);
  assert.equal(r.largeToolOutputs, 1);
  assert.equal(r.toolOutputBytes, r.bytes);
  assert.equal(r.mediaCount, 1);
  assert.deepEqual(r.warnings, []);
  const other = await scan(...['code_execution', 'bash_code_execution', 'text_editor_code_execution',
    'tool_search', 'advisor', 'mcp'].map(kind => claude('assistant', { type: kind + '_tool_result', content: [] })));
  assert.equal(other.toolOutputs, 6);
});

test('Claude replay entries measure physical bytes but cannot manufacture new executions', async () => {
  const replay = { type: 'api-request-blob', hash: 'PRIVATE-REFERENCE',
    message: { role: 'assistant', content: [
      { type: 'tool_use', name: 'inspect', input: {} }, result(image(data)),
    ] } };
  const r = await scan(replay, replay, { type: 'api-request-blob', sessionId: 'PRIVATE-SESSION', blob: data });
  assert.equal(r.toolOutputs, 0);
  assert.equal(r.toolCalls, 0);
  assert.equal(r.mediaCount, 2);
  assert.equal(r.repeatedMediaBytes, data.length);
  assert.equal(r.unknownBlocks, 1);
  assert.deepEqual(r.warnings, ['unknown_content']);
});

test('damaged, null or protected arguments are counted as calls without reliable repeats', async () => {
  const protectedCall = call('{}', { encrypted_function_args: ['PRIVATE-A'] });
  const input = [call(null), call('null'), call(''), call('no JSON'), call('{"target":'), protectedCall,
    claude('assistant', { type: 'tool_use', name: 'inspect', input: null })];
  const r = await scan(...input, ...input);
  assert.equal(r.toolCalls, 14);
  assert.equal(r.unmatchedCalls, 14);
  assert.equal(r.repeatedCalls, 0);
  assert.ok(r.warnings.includes('partial_arguments'));
  const visible = await scan(call('{}', { encrypted_function_args: [] }), call('{}'));
  assert.equal(visible.repeatedCalls, 1);
  assert.equal(visible.unmatchedCalls, 0);
});

test('JSON normalization rejects overflow, underflow and decimal precision loss in strings and object arguments', async () => {
  const unsafe = ['9007199254740993', '1e-400', '1e999', '1.0000000000000001', '2.00000000000000001'];
  const code = number => call('{"n":' + number + '}');
  const agent = number => '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"inspect","input":{"n":' +
    number + '}}]}}';
  for (const make of [code, agent]) {
    const r = await scan(...unsafe.map(make), ...['0', '1', '2'].map(make));
    assert.equal(r.unmatchedCalls, unsafe.length);
    assert.equal(r.repeatedCalls, 0);
    assert.deepEqual(r.warnings, ['partial_arguments']);
    const valid = await scan(...['0.01', '10.0e-3', '1e-2', '0.0100', '-0.01'].map(make));
    assert.equal(valid.unmatchedCalls, 0);
    assert.equal(valid.repeatedCalls, 3);
  }
});

test('unsupported events are distinct from unknown blocks on recognized lines', async () => {
  const r = await scan(
    event('PRIVATE-unfamiliar-event'), done({ type: 'PRIVATE-unfamiliar-turn' }),
    claude('user', { type: 'PRIVATE-block' }, image(data)),
    response('message', { content: [{ type: 'PRIVATE-unknown' }] })
  );
  assert.equal(r.unknown, 1);
  assert.equal(r.recognized, 3);
  assert.equal(r.unknownBlocks, 3);
  assert.equal(r.mediaBytes, data.length);
  assert.deepEqual(r.warnings, ['unknown', 'unknown_content', 'mixed']);
});

test('malformed data URL headers, malformed padding and empty declared media are coverage problems', async () => {
  const r = await scan(response('message', { content: [
    { type: 'input_image', image_url: 'data:image/png;base64QAAAAAA' },
    { type: 'input_image', image_url: 'data:image/png;base64,Q=Q=' },
    { type: 'input_audio', audio_url: 'data:audio/wav;base64,' },
  ] }), claude('user', image('')));
  assert.equal(r.invalidMedia, 4);
  assert.equal(r.externalMedia, 0);
  assert.equal(r.mediaBytes, 0);
  assert.equal(r.malformed, 0);
  assert.ok(r.warnings.includes('invalid_media'));
});
