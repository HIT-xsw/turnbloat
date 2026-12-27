/* Reproducible synthetic JSONL fixtures. No file access or network requests. */
(function (root) {
  'use strict';

  function timestamp(i) {
    return new Date(Date.UTC(2026, 0, 2, 12, 0, i * 7)).toISOString();
  }

  // Encode synthetic 8 kHz mono PCM as an actual WAV instead of shipping blobs.
  function audio(samples, period) {
    const data = new Uint8Array(44 + samples * 2);
    const header = new DataView(data.buffer);
    const label = (offset, text) => data.set(new TextEncoder().encode(text), offset);
    label(0, 'RIFF');
    header.setUint32(4, data.length - 8, true);
    label(8, 'WAVEfmt ');
    header.setUint32(16, 16, true);
    header.setUint16(20, 1, true);
    header.setUint16(22, 1, true);
    header.setUint32(24, 8000, true);
    header.setUint32(28, 16000, true);
    header.setUint16(32, 2, true);
    header.setUint16(34, 16, true);
    label(36, 'data');
    header.setUint32(40, data.length - 44, true);
    for (let i = 0; i < samples; i++) {
      header.setInt16(44 + i * 2, (i % period) * 30 - period * 15, true);
    }
    let binary = '';
    for (let i = 0; i < data.length; i += 8192) {
      binary += String.fromCharCode(...data.subarray(i, i + 8192));
    }
    return { type: 'input_audio', audio_url: 'data:audio/wav;base64,' + btoa(binary) };
  }

  function jsonl(lines) {
    return lines.map((entry, i) => JSON.stringify({ timestamp: timestamp(i), ...entry })).join('\n') + '\n';
  }

  function codex() {
    const lines = [
      { type: 'session_meta', payload: { id: 'synthetic', source: 'cli' } },
      { type: 'turn_context', payload: { turn_id: 'turn-1' } },
      { type: 'response_item', payload: { type: 'message', role: 'user',
        content: [{ type: 'input_text', text: 'Compare the test tones.' }] } },
    ];
    const clips = [audio(16000, 20), audio(12800, 16), audio(9600, 25)];
    const history = [];
    const captures = new Map([[1, 0], [8, 1], [12, 0], [22, 2]]);
    const snapshots = new Map([[4, [1]], [9, [1, 8]], [11, [1, 8]], [13, [8, 12]], [15, [8]], [23, [22]]]);
    const retries = new Map([[5, 2], [10, 2], [12, 1], [14, 2], [19, 18]]);
    for (let i = 0; i < 27; i++) {
      const call_id = 'call-' + i;
      const take = retries.get(i) ?? i;
      const call = { type: 'function_call', name: 'inspect_tone', call_id,
        arguments: JSON.stringify(i % 2 ? { take, channel: 1 } : { channel: 1, take }) };
      const rows = i === 3 ? 1900 : i === 20 ? 2140 : 52 + ((i * 347) % 703);
      const output = captures.has(i) ? [clips[captures.get(i)]] :
        'window,level_db,frequency_hz,confidence\n' + '0124,-21.88,00400.125000,0.998718250\n'.repeat(rows);
      const result = { type: 'function_call_output', call_id, output };
      history.push([call, result]);
      lines.push({ type: 'response_item', payload: call }, { type: 'response_item', payload: result });
      lines.push({ type: 'response_item', payload: { type: 'message', role: 'assistant',
        content: [{ type: 'output_text', text: 'Stable fundamental, no clipping. '.repeat(6 + (i * 47) % 190) }] } });
      lines.push(snapshots.has(i) ?
        { type: 'compacted', payload: { message: 'Tone review in progress.',
          replacement_history: snapshots.get(i).flatMap(index => history[index]) } } :
        { type: 'event_msg', payload: { type: 'agent_message', message: 'Reviewing tone ' + i } });
    }
    lines.push({ type: 'event_msg', payload: { type: 'task_complete', turn_id: 'turn-1' } });
    return jsonl(lines);
  }

  function claude() {
    const lines = [{ type: 'user', message: { role: 'user', content: 'Summarize the test tones.' } }];
    for (let i = 0; i < 23; i++) {
      const id = 'use-' + i;
      lines.push({ type: 'assistant', message: { role: 'assistant',
        content: [{ type: 'tool_use', id, name: 'inspect_tone', input: { take: i, channel: 1 } }] } });
      const content = i === 8 ? [{ type: 'image', source: { type: 'base64', media_type: 'image/gif',
        data: 'R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==' } }] :
        'metric,mean,spread\n' + 'level_db,-21.88,0.01\n'.repeat(30 + ((i * 127) % 390));
      lines.push({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content }] } });
      lines.push({ type: 'assistant', message: { role: 'assistant',
        content: [{ type: 'text', text: 'Range within tolerance. '.repeat(10 + (i * 31) % 90) }] } });
      lines.push(i === 12 ?
        { type: 'system', subtype: 'compact_boundary', compactMetadata: { trigger: 'manual' } } :
        { type: 'system', subtype: 'turn_duration', durationMs: 1200 });
    }
    lines.push(
      { type: 'user', message: { role: 'user', content: 'Any outliers?' } },
      { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'None found.' }] } },
      { type: 'system', subtype: 'turn_duration', durationMs: 400 },
    );
    return jsonl(lines);
  }

  const api = Object.freeze({ codex, claude });
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
    if (require.main === module) {
      const name = process.argv[2];
      if (name === 'codex' || name === 'claude') process.stdout.write(api[name]());
      else {
        process.stderr.write('Usage: node examples/samples.js codex|claude\n');
        process.exitCode = 2;
      }
    }
  } else root.TurnbloatSamples = api;
})(globalThis);
