/* Turnbloat · local, stream-oriented transcript analysis. CommonJS or classic script. */
(function (root) {
  'use strict';

  const limits = Object.freeze({
    structureBytes: 8 * 1024 * 1024,
    maxDepth: 64,
    structureItems: 100000,
    projectedStrings: 4096,
    history: 4096,
    findings: 128,
    buckets: 128,
    largeToolBytes: 64 * 1024,
    clusterLines: 20,
    clusterMs: 120000,
  });

  const DELTAS = [
    'bytes', 'lines', 'records', 'recognized', 'malformed', 'skipped', 'unknown',
    'compactions', 'compactClusters', 'compactionBytes', 'compactionMediaBytes',
    'compactionRepeatedMediaBytes', 'toolCalls', 'repeatedCalls', 'toolOutputs',
    'largeToolOutputs', 'toolOutputBytes', 'mediaCount', 'mediaBytes',
    'repeatedMediaCount', 'repeatedMediaBytes',
    'blank', 'invalidUtf8', 'projected', 'timedRecords', 'unknownBlocks',
    'compactionNotices', 'invalidMedia', 'externalMedia', 'unmatchedCalls',
  ];

  function compare(a, b) {
    const delta = {};
    for (const key of DELTAS) delta[key] = b[key] - a[key];
    return { version: 1, a, b, delta };
  }

  const encoder = new TextEncoder();
  const SLAB = 64 * 1024;
  const HASH_BLOCK = 128 * 1024;
  const PROJECTION_THRESHOLD = 16 * 1024;
  const object = x => !!x && typeof x === 'object' && !Array.isArray(x);
  const array = x => Array.isArray(x) ? x : [];
  const STRUCTURE = Symbol('complex_record');
  const OVERSIZED = Symbol('oversized');
  const BAD_JSON = Symbol('invalid_json');
  const BAD_UTF8 = Symbol('invalid_utf8');
  const LOSSY_NUMBER = Symbol('lossy_number');

  function decode(decoder, data, stream = false) {
    try { return decoder.decode(data, { stream }); }
    catch { throw BAD_UTF8; }
  }

  function parse(text, reviver) {
    try { return JSON.parse(text, reviver); }
    catch { throw BAD_JSON; }
  }

  // Compare decimal notation before and after JSON number conversion. Normalize
  // only insignificant zeroes and scale, so 1e-400 cannot collapse into 0.
  function decimalKey(text) {
    const [mantissa, scale = '0'] = text.toLowerCase().split('e');
    const dot = mantissa.indexOf('.');
    const digits = mantissa.replace('.', '').replace(/^-?0*/, '');
    if (!digits) return '0';
    let end = digits.length;
    while (digits[end - 1] === '0') end--;
    const exponent = Number(scale) + digits.length - end - (dot < 0 ? 0 : mantissa.length - 1 - dot);
    return (text[0] === '-' ? '-' : '') + digits.slice(0, end) + 'e' + exponent;
  }

  function preserveNumber(_key, value, context) {
    if (typeof value !== 'number') return value;
    const source = context?.source;
    if (!source || !Number.isFinite(value)) return LOSSY_NUMBER;
    const roundTrip = String(value);
    return source === roundTrip || decimalKey(source) === decimalKey(roundTrip) ? value : LOSSY_NUMBER;
  }

  // Depth and shape caps also protect canonicalization and inspection of hostile inputs.
  function parseRecord(s, refs) {
    let inside = false, depth = 0, items = 0, decimal = false;
    let quote = 0, escaped = false;
    const members = [];
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (inside) {
        if (c === 92) {
          escaped = true;
          i++;
        } else if (c === 34) {
          inside = false;
          // JSON.parse silently discards earlier duplicate members, which can
          // hide a whole media array or change an invocation's apparent input.
          let after = i + 1;
          while (s[after] === ' ' || s[after] === '\t' || s[after] === '\r' || s[after] === '\n') after++;
          if (s[after] === ':' && members[depth]) {
            const key = escaped ? parse(s.slice(quote, i + 1)) : s.slice(quote + 1, i);
            if (refs?.has(key)) throw STRUCTURE;
            if (members[depth].has(key)) throw BAD_JSON;
            members[depth].add(key);
          }
        }
      } else if (c === 34) {
        inside = true;
        quote = i;
        escaped = false;
      } else if (c === 123 || c === 91) {
        if (++depth > limits.maxDepth || ++items > limits.structureItems) throw STRUCTURE;
        members[depth] = c === 123 ? new Set() : null;
      } else if (c === 125 || c === 93) {
        members[depth] = null;
        if (--depth < 0) throw BAD_JSON;
      } else if (c === 44 && ++items > limits.structureItems) throw STRUCTURE;
      else if (c === 46 || ((c === 101 || c === 69) && s[i - 1] >= '0' && s[i - 1] <= '9')) decimal = true;
    }
    // Ordinary JSONL rows avoid the cost of visiting the entire parse tree.
    return parse(s, decimal ? preserveNumber : undefined);
  }

  async function digest(bytes) {
    if (!root.crypto?.subtle) throw new Error('Turnbloat requires Web Crypto.');
    return new Uint8Array(await root.crypto.subtle.digest('SHA-256', bytes));
  }

  // Base64 after JSON unescaping, without data URL header or ASCII whitespace.
  // The rolling fingerprint is SHA-256(previous_digest || fixed_block); its value
  // stays in memory only. Equal content matches even across different read sizes.
  class Payload {
    constructor() {
      this.valid = true;
      this.bytes = 0;
      this.tail = '';
      this.state = new Uint8Array();
      this.padding = 0;
      this.url = false;
      this.started = false;
    }

    async feed(text, last) {
      if (!this.valid) return;
      if (!this.started && text.length) {
        this.started = true;
        if (/^data:/i.test(text)) {
          this.url = true;
          const comma = text.indexOf(',');
          if (comma < 0 || comma > 512 ||
              !/^data:(?:image|audio|video|application)\/[^,;\s]+(?:;[^,\s]*)?;base64$/i.test(text.slice(0, comma))) {
            this.valid = false;
            return;
          }
          text = text.slice(comma + 1);
        }
      }
      const data = text.replace(/[\t\r\n ]+/g, '');
      const pad = data.indexOf('=');
      if (pad >= 0) this.padding += data.length - pad;
      const body = pad === -1 ? data : data.slice(0, pad);
      if (this.padding > 2 || (pad >= 0 && /[^=]/.test(data.slice(pad))) ||
          (this.padded && body.length > 0) || /[^A-Za-z0-9+/]/.test(body)) {
        this.valid = false;
        return;
      }
      this.padded = this.padding > 0;
      this.bytes += data.length;
      const input = this.tail + data;
      let offset = 0;
      while (input.length - offset >= HASH_BLOCK || (last && input.length > offset)) {
        const part = input.slice(offset, offset + HASH_BLOCK);
        const block = new Uint8Array(this.state.length + part.length);
        block.set(this.state);
        encoder.encodeInto(part, block.subarray(this.state.length));
        this.state = await digest(block);
        offset += part.length;
      }
      this.tail = input.slice(offset);
    }

    result() {
      if (!this.valid || !this.bytes || this.bytes % 4 === 1 ||
          (this.padding > 0 && this.bytes % 4 !== 0)) return this.url ? { url: true } : null;
      return { bytes: this.bytes, key: this.bytes + ':' + this.state.join('.'), url: this.url };
    }
  }

  // For multi-megabyte checkpoints, replace long JSON strings with private,
  // analysis-local labels. Validate every original fragment, hash possible media,
  // and JSON.parse the resulting skeleton to validate the enclosing structure.
  // A split escape (including \uXXXX) is deferred until the next slab.
  class Projection {
    constructor() {
      this.decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
      this.prefix = '@' + root.crypto.getRandomValues(new Uint32Array(4)).join('-') + ':';
      this.refs = new Map();
      this.inside = false;
      this.parts = [];
      this.textBytes = new Uint8Array(SLAB);
      this.written = 0;
      this.strings = 0;
      this.carry = '';
      this.token = '';
      this.payload = null;
    }

    append(s) {
      if (s) this.parts.push(s);
    }

    flush() {
      if (!this.parts.length) return;
      // Copy retained fragments rather than pinning their original slabs,
      // which may have held several megabytes of now-discarded Base64.
      const bytes = encoder.encode(this.parts.join(''));
      this.parts.length = 0;
      const size = this.written + bytes.length;
      if (size > limits.structureBytes) throw OVERSIZED;
      if (size > this.textBytes.length) {
        const data = new Uint8Array(Math.max(size, Math.min(this.textBytes.length * 2, limits.structureBytes)));
        data.set(this.textBytes);
        this.textBytes = data;
      }
      this.textBytes.set(bytes, this.written);
      this.written = size;
    }

    get text() {
      return decode(this.decoder, this.textBytes.subarray(0, this.written));
    }

    async feed(bytes, last = false) {
      const s = this.carry + decode(this.decoder, bytes, !last);
      this.carry = '';
      let pos = 0;
      while (pos < s.length) {
        if (!this.inside) {
          const quote = s.indexOf('"', pos);
          this.append(s.slice(pos, quote === -1 ? s.length : quote));
          if (quote === -1) break;
          if (++this.strings > 2 * limits.structureItems) throw STRUCTURE;
          this.inside = true;
          pos = quote + 1;
          continue;
        }
        let end = pos;
        for (; end < s.length; end++) {
          if (s[end] === '"') break;
          if (s[end] === '\\') {
            const width = s[end + 1] === 'u' ? 6 : 2;
            if (end + width > s.length) {
              this.carry = s.slice(end);
              break;
            }
            end += width - 1;
          }
        }
        this.token += s.slice(pos, end);
        const closed = end < s.length && !this.carry;
        if (this.payload || this.token.length >= PROJECTION_THRESHOLD) {
          this.payload ??= new Payload();
          await this.payload.feed(parse('"' + this.token + '"'), closed);
          this.token = '';
        }
        if (!closed) break;
        if (this.payload) {
          if (this.refs.size >= limits.projectedStrings) throw STRUCTURE;
          const label = this.prefix + this.refs.size;
          this.refs.set(label, this.payload.result());
          this.append('"' + label + '"');
          this.payload = null;
        } else this.append('"' + this.token + '"');
        this.token = '';
        this.inside = false;
        pos = end + 1;
      }
      this.flush();
      if (last && (this.inside || this.carry)) throw BAD_JSON;
    }
  }

  function reason(error) {
    if (error === BAD_JSON) return 'invalid_json';
    if (error === BAD_UTF8) return 'invalid_utf8';
    if (error === STRUCTURE) return 'complex_record';
    if (error === OVERSIZED) return 'oversized';
    throw error;
  }

  // A bounded byte buffer handles ordinary lines including chunked UTF-8.
  // An unbounded line switches to the streaming projection above at 8 MiB.
  class LineReader {
    constructor() {
      this.decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
      this.data = new Uint8Array(SLAB);
      this.reset();
    }

    reset() {
      this.used = 0;
      this.size = 0;
      this.projection = null;
      this.failure = '';
    }

    async append(part) {
      this.size += part.length;
      if (this.failure || !part.length) return;
      try {
        if (!this.projection && this.size > limits.structureBytes) {
          this.projection = new Projection();
          for (let i = 0; i < this.used; i += SLAB) {
            await this.projection.feed(this.data.subarray(i, Math.min(i + SLAB, this.used)));
          }
          this.used = 0;
        }
        if (this.projection) {
          for (let pos = 0; pos < part.length;) {
            const n = Math.min(SLAB - this.used, part.length - pos);
            this.data.set(part.subarray(pos, pos + n), this.used);
            this.used += n;
            pos += n;
            if (this.used === SLAB) {
              await this.projection.feed(this.data.subarray(0, this.used));
              this.used = 0;
            }
          }
        } else {
          if (this.size > this.data.length) {
            const larger = new Uint8Array(Math.min(limits.structureBytes, this.data.length * 2));
            larger.set(this.data);
            this.data = larger;
          }
          this.data.set(part, this.used);
          this.used += part.length;
        }
      } catch (error) {
        this.failure = reason(error);
      }
    }

    async read(first) {
      if (this.failure) return { failure: this.failure };
      try {
        let s;
        const bytes = this.data.subarray(0, this.used);
        if (this.projection) {
          await this.projection.feed(bytes, true);
          s = this.projection.text;
        } else s = decode(this.decoder, bytes);
        if (first && s.charCodeAt(0) === 0xfeff) s = s.slice(1);
        if (/^[\t ]*$/.test(s)) return { blank: true };
        return { row: parseRecord(s, this.projection?.refs), refs: this.projection?.refs };
      } catch (error) {
        return { failure: reason(error) };
      }
    }
  }

  const CODEX_OTHER = new Set([
    'session_meta', 'turn_context', 'token_usage_record', 'retained_context',
    'dynamic_tools_updated', 'security_risk_score', 'world_state', 'realtime_item',
    'inter_agent_communication', 'inter_agent_communication_metadata',
  ]);
  // Recognize the event envelope only for known variants. An unknown event
  // must not silently turn an unsupported file into a clean Codex report.
  const CODEX_EVENTS = new Set([
    'error', 'warning', 'stream_error', 'deprecation_notice', 'auth_recovery_started',
    'auth_recovery_completed', 'guardian_warning', 'guardian_assessment', 'model_reroute',
    'model_verification', 'turn_moderation_metadata', 'safety_buffering', 'context_compacted',
    'thread_rolled_back', 'thread_settings_applied', 'thread_goal_updated', 'thread_queue_changed',
    'realtime_conversation_started', 'realtime_conversation_closed', 'realtime_conversation_sdp',
    'realtime_conversation_realtime', 'realtime_conversation_list_voices_response',
    'task_started', 'task_complete', 'turn_started', 'turn_complete', 'turn_aborted', 'token_count',
    'agent_message', 'agent_message_delta', 'agent_message_content_delta', 'user_message',
    'agent_reasoning', 'agent_reasoning_delta', 'agent_reasoning_raw_content',
    'agent_reasoning_raw_content_delta', 'agent_reasoning_section_break', 'session_configured',
    'environment_connected', 'environment_disconnected', 'mcp_startup_update', 'mcp_startup_complete',
    'mcp_tool_call_begin', 'mcp_tool_call_progress', 'mcp_tool_call_end', 'web_search_begin',
    'web_search_end', 'image_generation_begin', 'image_generation_end', 'exec_command_begin',
    'exec_command_output_delta', 'exec_command_end', 'terminal_interaction', 'view_image_tool_call',
    'exec_approval_request', 'request_permissions', 'request_user_input', 'dynamic_tool_call_request',
    'dynamic_tool_call_response', 'elicitation_request', 'elicitation_abandoned',
    'apply_patch_approval_request', 'patch_apply_begin', 'patch_apply_updated', 'patch_apply_end',
    'turn_diff', 'plan_update', 'plan_delta', 'shutdown_complete', 'entered_review_mode',
    'exited_review_mode', 'raw_response_item', 'raw_response_completed', 'item_started',
    'item_completed', 'hook_started', 'hook_completed', 'reasoning_content_delta',
    'reasoning_raw_content_delta', 'collab_agent_spawn_begin', 'collab_agent_spawn_end',
    'collab_agent_interaction_begin', 'collab_agent_interaction_end', 'collab_waiting_begin',
    'collab_waiting_end', 'collab_close_begin', 'collab_close_end', 'collab_resume_begin',
    'collab_resume_end', 'sub_agent_activity',
  ]);
  const RESPONSE_ITEMS = new Set([
    'additional_tools', 'message', 'agent_message', 'reasoning', 'local_shell_call',
    'function_call', 'tool_search_call', 'function_call_output', 'tool_search_output',
    'custom_tool_call', 'custom_tool_call_output', 'web_search_call', 'image_generation_call',
    'configuration_update', 'compaction', 'compaction_summary', 'context_compaction', 'compaction_trigger',
  ]);
  const CLAUDE_OTHER = new Set([
    'file-history-snapshot', 'file-history-delta', 'progress', 'attachment', 'summary',
    'custom-title', 'ai-title', 'queue-operation', 'agent-name', 'permission-mode',
    'session-owner', 'last-prompt', 'agent-color', 'mode', 'pr-link',
    'api-request', 'api-request-route', 'api-request-shape', 'api-request-blob',
    'cost-state', 'tools-used', 'data-flow-records', 'fork-context-ref',
  ]);
  const CLAUDE_SYSTEM = new Set([
    'compact_boundary', 'microcompact_boundary', 'turn_duration', 'local_command',
    'stop_hook_summary', 'agents_killed', 'api_error', 'init', 'status',
    'hook_started', 'hook_progress', 'hook_response', 'task_started', 'task_progress',
    'task_notification', 'files_persisted', 'permission_denied',
  ]);
  const SERVER_RESULTS = new Set([
    'web_search_tool_result', 'web_fetch_tool_result', 'code_execution_tool_result',
    'bash_code_execution_tool_result', 'text_editor_code_execution_tool_result',
    'tool_search_tool_result', 'advisor_tool_result', 'mcp_tool_result',
  ]);
  const OTHER_TURN_ITEMS = new Set([
    'UserMessage', 'HookPrompt', 'AgentMessage', 'Plan', 'Reasoning', 'CollabAgentToolCall',
    'SubAgentActivity', 'WebSearch', 'ImageView', 'EnteredReviewMode', 'ExitedReviewMode', 'FileChange',
  ]);
  const OTHER_BLOCKS = new Set([
    'text', 'Text', 'input_text', 'output_text', 'reasoning_text', 'thinking', 'redacted_thinking',
    'encrypted_content', 'inputText', 'skill', 'mention', 'tool_reference',
    'tool_use', 'server_tool_use', 'mcp_tool_use', 'container_upload', 'compaction',
    'search_result', 'web_search_result', 'browser_state', 'code_execution_output',
  ]);

  function formatOf(row) {
    if (!object(row)) return 'unknown';
    const { type, payload, message } = row;
    if (object(payload) && (CODEX_OTHER.has(type) || type === 'compacted' ||
        (type === 'event_msg' && CODEX_EVENTS.has(payload.type)) ||
        (type === 'response_item' && RESPONSE_ITEMS.has(payload.type)))) {
      return 'codex';
    }
    if (((type === 'assistant' || type === 'user') && object(message) &&
        (Array.isArray(message.content) || typeof message.content === 'string')) ||
        (type === 'system' && CLAUDE_SYSTEM.has(row.subtype)) ||
        (type === 'api-request-blob' && (row.hash || object(message))) ||
        (CLAUDE_OTHER.has(type) && (row.uuid || row.sessionId || row.snapshot || row.messageId || row.leafUuid))) {
      return 'claude';
    }
    return 'unknown';
  }

  function timestamp(s) {
    if (typeof s !== 'string' || s.length > 40 ||
        !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(s)) return null;
    const ms = Date.parse(s);
    if (!Number.isFinite(ms) || Number(s.slice(11, 13)) >= 24) return null;
    // Some engines normalize impossible dates such as February 31 to March.
    const day = s.slice(0, 10);
    const date = new Date(day + 'T00:00:00Z');
    return Number.isFinite(date.getTime()) && date.toISOString().startsWith(day) ? ms : null;
  }

  // Only inspect typed content slots. No recursive searches in tool arguments,
  // arbitrary metadata or user text. Paths below are built from the schema.
  function contentMedia(item, ctx, path) {
    const { media, external, unsupported } = ctx;
    if (!object(item)) return unsupported();
    if (item.type === 'tool_result' || SERVER_RESULTS.has(item.type)) {
      const body = item.content;
      if (Array.isArray(body)) blocks(body, ctx, path + '/content');
      else if (typeof body === 'string' || body === undefined) return;
      // Hosted tools can return a structured result rather than client blocks.
      else if (item.type === 'tool_result' || !object(body) || typeof body.type !== 'string') unsupported();
      else if (item.type === 'web_fetch_tool_result' && body.type === 'web_fetch_result') {
        if (body.content?.type === 'document') contentMedia(body.content, ctx, path + '/content/content');
        else unsupported();
      }
      return;
    }
    if (item.type === 'input_image' || item.type === 'image_url') {
      if (item.file_id) external();
      if (!item.file_id || item.image_url !== undefined) {
        media(item.image_url?.url ?? item.image_url, path + '/image_url');
      }
    } else if (item.type === 'input_audio') {
      if (item.file_id) external();
      if (item.audio_url !== undefined) media(item.audio_url, path + '/audio_url');
      if (item.input_audio !== undefined) media(item.input_audio?.data, path + '/input_audio/data', 'required');
      if (item.data !== undefined || (!item.file_id && item.input_audio === undefined && item.audio_url === undefined)) {
        media(item.data, path + '/data', 'required');
      }
    } else if (item.type === 'inputImage' || item.type === 'inputAudio') {
      // Codex DynamicToolCall uses camelCase for these content items.
      const key = item.type === 'inputImage' ? 'imageUrl' : 'audioUrl';
      media(item[key], path + '/' + key);
    } else if (item.type === 'input_video') {
      media(item.video_url, path + '/video_url');
    } else if (item.type === 'input_file') {
      if (item.file_id || item.file_url) external();
      if (item.file_data !== undefined || (!item.file_id && !item.file_url)) {
        media(item.file_data, path + '/file_data', 'required');
      }
    } else if (['image', 'audio', 'video', 'document'].includes(item.type)) {
      const source = item.source;
      if (source?.type === 'base64') media(source.data, path + '/source/data', 'required');
      else if (source?.type === 'url') media(source.url, path + '/source/url');
      else if (source?.type === 'file' && source.file_id) external();
      else if (item.type === 'document' && source?.type === 'text' && typeof source.data === 'string') return;
      else if (item.type === 'document' && source?.type === 'content') {
        blocks(source.content, ctx, path + '/source/content', true);
      } else if (source !== undefined) ctx.invalidMedia++;
      else if (item.file_id) external();
      else if (item.data !== undefined) media(item.data, path + '/data', 'required');
      else if (item.type === 'image') media(item.image_url, path + '/image_url');
      else if (item.type === 'audio') media(item.audio_url, path + '/audio_url');
      else ctx.invalidMedia++;
    } else if (item.type === 'local_image' || item.type === 'local_audio') external();
    else if (!OTHER_BLOCKS.has(item.type)) unsupported();
  }

  function blocks(items, ctx, path, required = false) {
    if (!Array.isArray(items)) {
      if (required) ctx.unsupported();
      return;
    }
    for (const [i, block] of items.entries()) contentMedia(block, ctx, path + '/' + i);
  }

  function outputMedia(output, ctx, path) {
    if (typeof output === 'string') return;
    if (Array.isArray(output)) blocks(output, ctx, path);
    else if (object(output) && typeof output.content === 'string') return;
    else blocks(output?.content, ctx, path + '/content', true);
  }

  function responseMedia(item, ctx, path) {
    if (!object(item)) return ctx.unsupported();
    if (item.type === 'message' || item.type === 'agent_message') {
      blocks(item.content, ctx, path + '/content', true);
    } else if (item.type === 'function_call_output' || item.type === 'custom_tool_call_output') {
      outputMedia(item.output, ctx, path + '/output');
    } else if (item.type === 'image_generation_call') generatedImage(item, ctx, path);
    else if (!RESPONSE_ITEMS.has(item.type)) contentMedia(item, ctx, path);
  }

  function replayMedia(metadata, ctx, path) {
    if (metadata != null && !object(metadata)) return ctx.unsupported();
    if (metadata?.image_replay_sources != null && !Array.isArray(metadata.image_replay_sources)) {
      return ctx.unsupported();
    }
    for (const [i, source] of array(metadata?.image_replay_sources).entries()) {
      ctx.media(source?.original_data_url, path + '/image_replay_sources/' + i + '/original_data_url');
    }
  }

  function historyMedia(payload, ctx) {
    // Checkpoint history stores copies, not new executions.
    for (const key of ['replacement_history', 'guardian_history']) {
      if (payload[key] != null && !Array.isArray(payload[key])) {
        ctx.unsupported();
        continue;
      }
      for (const [i, entry] of array(payload[key]).entries()) {
        const path = '/payload/' + key + '/' + i;
        const wrapped = object(entry?.item);
        responseMedia(wrapped ? entry.item : entry, ctx, wrapped ? path + '/item' : path);
        replayMedia(entry?.metadata, ctx, path + '/metadata');
      }
    }
    if (payload.replacement_history_metadata != null && (!Array.isArray(payload.replacement_history_metadata) ||
        payload.replacement_history_metadata.length !== payload.replacement_history?.length)) ctx.unsupported();
    for (const [i, metadata] of array(payload.replacement_history_metadata).entries()) {
      replayMedia(metadata, ctx, '/payload/replacement_history_metadata/' + i);
    }
  }

  function mcpMedia(result, ctx, path) {
    if (!Array.isArray(result?.content)) return ctx.unsupported();
    for (const [i, block] of array(result?.content).entries()) {
      const slot = path + '/content/' + i;
      if (block?.type === 'image' || block?.type === 'audio') {
        ctx.media(block.data, slot + '/data', 'required');
      } else if (block?.type === 'resource' && block.resource?.blob !== undefined) {
        ctx.media(block.resource.blob, slot + '/resource/blob', 'required');
      } else if (block?.type === 'resource_link') ctx.external();
      else if (block?.type !== 'text' && !(block?.type === 'resource' && typeof block.resource?.text === 'string')) {
        ctx.unsupported();
      }
    }
  }

  function generatedImage(item, ctx, path) {
    // During migration the file reference and an empty result may coexist.
    if (item.fileId || item.file_id) ctx.external();
    else if (item.status !== 'failed' || item.result) ctx.media(item.result, path + '/result', 'required');
  }

  function inspectTurn(p, ctx) {
    const { item } = p;
    if (!object(item)) {
      ctx.unsupported();
      return;
    }
    const done = p.type === 'item_completed';
    const path = '/payload/item';
    blocks(item.content, ctx, path + '/content', item.type === 'UserMessage' || item.type === 'AgentMessage');
    switch (item.type) {
      case 'FunctionCallOutput':
        if (item.output != null || done) outputMedia(item.output, ctx, path + '/output');
        // Other explicit kinds deliver a delegation/automation prompt.
        if (item.kind != null && !['toolResult', 'delegation', 'automation'].includes(item.kind)) ctx.unsupported();
        ctx.output = done && item.output != null && (item.kind == null || item.kind === 'toolResult');
        break;
      case 'CommandExecution':
        ctx.output = done && (typeof item.aggregated_output === 'string' || typeof item.aggregatedOutput === 'string');
        if (done && !ctx.output) ctx.unsupported();
        if ((item.aggregated_output != null && typeof item.aggregated_output !== 'string') ||
            (item.aggregatedOutput != null && typeof item.aggregatedOutput !== 'string')) ctx.unsupported();
        break;
      case 'McpToolCall':
        if (done) ctx.call(item.type, item.server, item.tool, item.arguments);
        if (item.result != null) mcpMedia(item.result, ctx, path + '/result');
        ctx.output = done && (item.result != null || item.error != null);
        break;
      case 'DynamicToolCall':
        if (done) ctx.call(item.type, item.namespace, item.tool, item.arguments);
        dynamicResult(item, ctx, path, done);
        break;
      case 'ImageGeneration':
        generatedImage(item, ctx, path);
        break;
      case 'Extension':
        if (item.kind === 'image_gen.generation') generatedImage(item, ctx, path);
        else if (!['clock.sleep', 'web.search'].includes(item.kind)) ctx.unsupported();
        break;
      case 'ContextCompaction':
        ctx.notice = done;
        break;
      default:
        if (!OTHER_TURN_ITEMS.has(item.type)) ctx.unsupported();
    }
  }

  const RESULT_ITEMS = new Set(['function_call_output', 'custom_tool_call_output', 'tool_search_output']);

  function dynamicResult(item, ctx, path, completed) {
    const fields = ['content_items', 'contentItems'].filter(key => item[key] != null);
    for (const key of fields) blocks(item[key], ctx, path + '/' + key, true);
    ctx.output = completed && (fields.length > 0 || item.error != null);
  }

  // Legacy completion events can carry another physical copy of a result.
  // A repeated event never implies another invocation. Charge each row once.
  function legacyResult(p, ctx) {
    if (p.type === 'exec_command_end') {
      ctx.output = true;
      const fields = ['aggregated_output', 'aggregatedOutput', 'stdout', 'stderr', 'formatted_output'];
      if (fields.some(key => p[key] != null && typeof p[key] !== 'string') ||
          (!fields.some(key => typeof p[key] === 'string') && !Number.isInteger(p.exit_code))) ctx.unsupported();
    } else if (p.type === 'mcp_tool_call_end') {
      ctx.output = true;
      const result = p.result;
      if (!object(result)) ctx.unsupported();
      else if (Object.hasOwn(result, 'Ok')) {
        mcpMedia(result.Ok, ctx, '/payload/result/Ok');
        if (Object.hasOwn(result, 'Err')) ctx.unsupported();
      } else if (Object.hasOwn(result, 'Err')) {
        if (typeof result.Err !== 'string') ctx.unsupported();
      } else mcpMedia(result, ctx, '/payload/result');
    } else if (p.type === 'dynamic_tool_call_response') {
      dynamicResult(p, ctx, '/payload', true);
      if (!ctx.output) ctx.unsupported();
      ctx.output = true;
    } else if (p.type === 'raw_response_item') {
      responseMedia(p.item, ctx, '/payload/item');
      ctx.output = RESULT_ITEMS.has(p.item?.type);
    }
  }

  function inspectCodex(row, ctx) {
    const { type, payload: p } = row;
    if (type === 'compacted') {
      ctx.compaction = true;
      historyMedia(p, ctx);
    } else if (type === 'response_item') {
      responseMedia(p, ctx, '/payload');
      replayMedia(row.metadata, ctx, '/metadata');
      ctx.notice = ['compaction', 'compaction_summary', 'context_compaction'].includes(p.type);
      ctx.output = RESULT_ITEMS.has(p.type);
      if (p.type === 'function_call') {
        const protectedArgs = p.encrypted_function_args;
        const visible = protectedArgs == null || (Array.isArray(protectedArgs) && !protectedArgs.length);
        ctx.call(p.type, p.namespace, p.name, visible ? p.arguments : undefined);
      }
      if (p.type === 'custom_tool_call') ctx.call(p.type, p.namespace, p.name, p.input);
      if (p.type === 'local_shell_call') ctx.call(p.type, null, 'shell', p.action);
      if (p.type === 'tool_search_call') ctx.call(p.type, null, 'search', p.arguments);
      if (p.type === 'web_search_call') ctx.call(p.type, null, 'web', p.action);
    } else if (type === 'event_msg') {
      ctx.notice = p.type === 'context_compacted';
      if (p.type === 'user_message') {
        for (const key of ['images', 'local_images', 'audio', 'audio_references', 'file_ids']) {
          if (p[key] != null && !Array.isArray(p[key])) ctx.unsupported();
        }
        for (const [i, image] of array(p.images).entries()) ctx.media(image, '/payload/images/' + i);
        for (const file of array(p.local_images)) {
          if (typeof file === 'string' && file.trim()) ctx.external();
          else ctx.unsupported();
        }
        for (const [i, audio] of array(p.audio).entries()) ctx.media(audio, '/payload/audio/' + i);
        for (const [i, ref] of array(p.audio_references).entries()) {
          if (!ref?.file_id || ref.audio_url !== undefined) {
            ctx.media(ref?.audio_url, '/payload/audio_references/' + i + '/audio_url');
          }
          if (ref?.file_id) ctx.external();
        }
        for (const id of array(p.file_ids)) if (id) ctx.external();
      }
      if (p.type === 'image_generation_end') generatedImage(p, ctx, '/payload');
      if (p.type === 'item_completed' || p.type === 'item_started') inspectTurn(p, ctx);
      else legacyResult(p, ctx);
    }
  }

  function inspectClaude(row, ctx) {
    const { type, message, toolUseResult } = row;
    ctx.compaction = type === 'system' && row.subtype === 'compact_boundary';
    ctx.notice = type === 'user' && row.isCompactSummary === true;
    if (type === 'attachment') {
      const item = row.attachment;
      if (!object(item)) return ctx.unsupported();
      if (['image', 'audio', 'video', 'document'].includes(item.type)) {
        return contentMedia(item, ctx, '/attachment');
      }
      if (item.type === 'file') {
        const body = item.content;
        if (object(body) && ['image', 'audio', 'video', 'document'].includes(body.type)) {
          if (body.file?.base64 !== undefined) {
            ctx.media(body.file.base64, '/attachment/content/file/base64', 'required');
            if (body.source === undefined && body.data === undefined) return;
          }
          return contentMedia(body, ctx, '/attachment/content');
        }
        if (body?.type === 'text' && typeof body.file?.content === 'string') return;
        if (typeof item.filename === 'string' || typeof item.filePath === 'string') ctx.external();
      }
      // A recognized attachment envelope does not guarantee coverage of
      // every plugin-specific payload. Never treat an unknown shape as zero.
      return ctx.unsupported();
    }
    if (type === 'api-request-blob') {
      // Request replays can store another copy. Never infer a new tool call.
      if (Array.isArray(message?.content)) blocks(message.content, ctx, '/message/content');
      else if (typeof message?.content !== 'string') ctx.unsupported();
      return;
    }
    if (type !== 'assistant' && type !== 'user') return;
    blocks(message.content, ctx, '/message/content');
    for (const item of array(message.content)) {
      if (!object(item)) continue;
      if ((type === 'assistant' && item.type === 'tool_result') ||
          (type === 'user' && (SERVER_RESULTS.has(item.type) || ['tool_use', 'server_tool_use', 'mcp_tool_use'].includes(item.type)))) {
        ctx.unsupported();
      }
      if (type === 'assistant' && (item.type === 'tool_use' || item.type === 'server_tool_use')) {
        ctx.call(item.type, item.toolset_name, item.name, item.input);
      }
      if (type === 'assistant' && item.type === 'mcp_tool_use') {
        ctx.call(item.type, item.server_name, item.name, item.input);
      }
      if ((type === 'user' && item.type === 'tool_result') ||
          (type === 'assistant' && SERVER_RESULTS.has(item.type))) ctx.output = true;
    }
    // Count bytes physically repeated in image/document tool metadata, while
    // still classifying the entire JSONL line as just one result row.
    if (ctx.output && type === 'user') {
      ctx.media(toolUseResult?.file?.base64, '/toolUseResult/file/base64', 'raw');
      ctx.media(toolUseResult?.base64, '/toolUseResult/base64', 'raw');
      blocks(toolUseResult, ctx, '/toolUseResult');
    }
  }

  function inspect(row, format, collect, call) {
    // Pointers from the log are *only* compared with known typed slot names.
    // Never follow an input pointer, digest, file path or external URL.
    const references = format === 'codex' ? array(row.images) : [];
    const slots = references.length ? new Set(references.map(image => image?.pointer)) : null;
    const ctx = {
      output: false, compaction: false, notice: false, unknownBlocks: 0,
      externalMedia: references.length, invalidMedia: 0, call,
      unsupported() { ctx.unknownBlocks++; },
      external() { ctx.externalMedia++; },
      media(value, path, kind = 'url') {
        if (slots?.has(path)) return;
        if (kind === 'raw' && value === undefined) return;
        if (typeof value !== 'string' || !value.trim()) {
          ctx.invalidMedia++;
          return;
        }
        if (typeof value === 'string' && value.startsWith('@codex-rollout-image:')) return ctx.external();
        collect(value, kind === 'url');
      },
    };
    if (format === 'codex' && row.images != null && !Array.isArray(row.images)) ctx.unsupported();
    if (format === 'codex') inspectCodex(row, ctx);
    else inspectClaude(row, ctx);
    return ctx;
  }

  // Sort object keys recursively. Arrays retain their order. Custom tool input
  // is opaque text; only function_call.arguments contains a nested JSON wire form.
  function canonical(kind, namespace, name, input, refs) {
    if (typeof name !== 'string' || !name || input == null ||
        (namespace != null && typeof namespace !== 'string')) return null;
    if (kind === 'function_call' && typeof input === 'string') {
      if (input.length > limits.structureBytes || refs?.has(input)) return null;
      input = parseRecord(input);
    }
    if (kind === 'custom_tool_call' ? typeof input !== 'string' : !object(input) && !Array.isArray(input)) return null;
    return JSON.stringify([kind, namespace ?? null, name, input], (key, value) => {
      if (value === LOSSY_NUMBER || refs?.has(key) || refs?.has(value)) throw STRUCTURE;
      if (typeof value === 'number' && (!Number.isFinite(value) ||
          (Number.isInteger(value) && !Number.isSafeInteger(value)))) throw STRUCTURE;
      if (!object(value)) return value;
      const sorted = Object.create(null);
      for (const property of Object.keys(value).sort()) sorted[property] = value[property];
      return sorted;
    });
  }

  class History {
    constructor() {
      this.entries = new Map();
      this.next = 1;
    }

    observe(key, line, warnings) {
      const prior = this.entries.get(key);
      if (prior) {
        this.entries.delete(key);
        this.entries.set(key, prior);
        return prior;
      }
      if (this.entries.size >= limits.history) {
        this.entries.delete(this.entries.keys().next().value);
        warnings.add('bounded_history');
      }
      this.entries.set(key, { firstLine: line, groupId: this.next++ });
      return null;
    }
  }

  const BUCKET_FIELDS = [
    'bytes', 'mediaBytes', 'repeatedMediaBytes', 'compactions', 'toolCalls',
    'repeatedCalls', 'toolOutputBytes', 'malformed', 'skipped', 'unknown',
  ];

  // Contiguous aligned buckets. Coarsen both old and new lines at the same
  // rate, so the timeline never silently discards either end of a long file.
  class Timeline {
    constructor() {
      this.width = 1;
      this.buckets = [];
    }

    push(line, bytes) {
      const list = this.buckets;
      if (line > limits.buckets * this.width) {
        for (let i = 0; i < list.length; i += 2) {
          const left = list[i], right = list[i + 1];
          for (const key of BUCKET_FIELDS) left[key] += right[key];
          left.endLine = right.endLine;
          list[i / 2] = left;
        }
        list.length /= 2;
        this.width *= 2;
      }
      if ((line - 1) % this.width === 0) {
        const bucket = { startLine: line };
        for (const key of BUCKET_FIELDS) bucket[key] = 0;
        list.push(bucket);
      }
      const bucket = list.at(-1);
      bucket.endLine = line;
      bucket.bytes += bytes;
      return bucket;
    }
  }

  // Keep the best evidence under a fixed budget. A large malformed row or a
  // late checkpoint can still surface after millions of minor duplicates.
  function higherPriority(a, b) {
    const rank = { info: 0, warning: 1, high: 2 };
    return rank[a.severity] - rank[b.severity] || a.bytes - b.bytes ||
      a.count - b.count || b.startLine - a.startLine;
  }

  class Evidence {
    constructor(warnings) {
      this.items = [];
      this.warnings = warnings;
      this.lowest = 0;
      this.total = 0;
    }

    add(finding) {
      const list = this.items;
      this.total++;
      if (list.length < limits.findings) {
        if (list.length && higherPriority(finding, list[this.lowest]) < 0) this.lowest = list.length;
        list.push(finding);
      } else {
        this.warnings.add('truncated_findings');
        if (higherPriority(finding, list[this.lowest]) <= 0) return;
        list[this.lowest] = finding;
        for (let i = 0; i < list.length; i++) {
          if (higherPriority(list[i], list[this.lowest]) < 0) this.lowest = i;
        }
      }
    }
  }

  function marked(kind, severity, line, bytes, extra) {
    return { kind, severity, startLine: line, endLine: line, bytes, count: 1, ...extra };
  }

  class Checkpoints {
    constructor(report, evidence) {
      this.report = report;
      this.evidence = evidence;
      this.last = null;
      this.cluster = null;
    }

    close() {
      if (this.cluster?.count > 1) {
        this.report.compactClusters++;
        this.evidence.add(this.cluster);
      }
      this.cluster = null;
    }

    add(format, line, time, bytes, mediaBytes, repeatedMediaBytes) {
      const prior = this.last?.format === format ? this.last : null;
      const gapLines = prior ? line - prior.line : null;
      const gapMs = prior && time !== null && prior.time !== null && time >= prior.time ?
        time - prior.time : null;
      const near = prior && (gapLines <= limits.clusterLines || (gapMs !== null && gapMs <= limits.clusterMs));
      const detail = { mediaBytes, repeatedMediaBytes, gapLines, gapMs };
      this.evidence.add(marked('compaction', 'info', line, bytes, detail));
      if (!near) {
        this.close();
        this.cluster = marked('compact_cluster', 'high', line, bytes, {
          mediaBytes, repeatedMediaBytes, durationMs: 0,
        });
      } else {
        const c = this.cluster;
        c.endLine = line;
        c.count++;
        c.bytes += bytes;
        c.mediaBytes += mediaBytes;
        c.repeatedMediaBytes += repeatedMediaBytes;
        c.durationMs = c.durationMs === null || gapMs === null ? null : c.durationMs + gapMs;
      }
      this.last = { format, line, time };
      const r = this.report;
      r.compactions++;
      r.compactionBytes += bytes;
      r.compactionMediaBytes += mediaBytes;
      r.compactionRepeatedMediaBytes += repeatedMediaBytes;
    }
  }

  class Analysis {
    constructor() {
      this.warnings = new Set();
      this.timeline = new Timeline();
      this.evidence = new Evidence(this.warnings);
      this.calls = new History();
      this.media = new History();
      this.report = {
        version: 1, format: 'unknown',
        bytes: 0, lines: 0, records: 0, recognized: 0, blank: 0, timedRecords: 0,
        malformed: 0, invalidUtf8: 0, skipped: 0, unknown: 0, unknownBlocks: 0, projected: 0,
        largestLineBytes: 0, maxLineBytes: limits.structureBytes,
        compactions: 0, compactionNotices: 0, compactClusters: 0, compactionBytes: 0,
        compactionMediaBytes: 0, compactionRepeatedMediaBytes: 0,
        toolCalls: 0, repeatedCalls: 0, unmatchedCalls: 0, toolOutputs: 0, largeToolOutputs: 0,
        mediaCount: 0, repeatedMediaCount: 0, invalidMedia: 0, externalMedia: 0, mediaBytes: 0, repeatedMediaBytes: 0,
        toolOutputBytes: 0, buckets: this.timeline.buckets, findings: this.evidence.items,
        totalFindings: 0, warnings: [],
      };
      this.checkpoints = new Checkpoints(this.report, this.evidence);
    }

    async line(reader, ending) {
      const r = this.report;
      const bytes = reader.size + ending;
      const line = ++r.lines;
      r.bytes += bytes;
      r.largestLineBytes = Math.max(r.largestLineBytes, bytes);
      const bucket = this.timeline.push(line, bytes);
      const { row, refs, failure, blank } = await reader.read(line === 1);
      reader.reset();
      if (blank) {
        r.blank++;
        return;
      }
      if (failure) {
        const kind = failure === 'complex_record' || failure === 'oversized' ? 'skipped' : 'malformed';
        if (failure === 'invalid_utf8') r.invalidUtf8++;
        if (failure === 'invalid_utf8' || failure === 'complex_record') this.warnings.add(failure);
        r[kind]++;
        bucket[kind]++;
        this.warnings.add(kind);
        this.evidence.add(marked(kind, bytes >= limits.largeToolBytes ? 'high' : 'warning', line, bytes, { reason: failure }));
        return;
      }
      r.records++;
      if (refs) {
        r.projected++;
        this.warnings.add('projected');
      }
      const format = formatOf(row);
      if (format === 'unknown') {
        r.unknown++;
        bucket.unknown++;
        this.warnings.add('unknown');
        this.evidence.add(marked('unknown', 'info', line, bytes));
        return;
      }
      if (r.format === 'unknown') r.format = format;
      else if (r.format !== format) {
        this.warnings.add('mixed');
        r.format = 'mixed';
      }
      r.recognized++;
      const time = timestamp(row.timestamp);
      if (time !== null) r.timedRecords++;
      const inputs = [], calls = [];
      const flags = inspect(row, format,
        (value, urlOnly) => inputs.push({ value, urlOnly }),
        (kind, namespace, name, input) => calls.push({ kind, namespace, name, input }));
      if (flags.invalidMedia) {
        r.invalidMedia += flags.invalidMedia;
        this.warnings.add('invalid_media');
      }
      if (flags.unknownBlocks) {
        r.unknownBlocks += flags.unknownBlocks;
        this.warnings.add('unknown_content');
      }
      let mediaBytes = 0, repeatedMediaBytes = 0;
      for (const { value, urlOnly } of inputs) {
        let payload = refs?.get(value);
        if (payload === undefined) {
          if (urlOnly && !/^data:/i.test(value)) {
            flags.externalMedia++;
            continue;
          }
          const stream = new Payload();
          await stream.feed(value, true);
          payload = stream.result();
        }
        if (urlOnly && !payload?.url) {
          flags.externalMedia++;
          continue;
        }
        if (!payload?.bytes) {
          this.warnings.add('invalid_media');
          r.invalidMedia++;
          continue;
        }
        const prior = this.media.observe(payload.key, line, this.warnings);
        r.mediaCount++;
        mediaBytes += payload.bytes;
        if (prior) {
          repeatedMediaBytes += payload.bytes;
          r.repeatedMediaCount++;
          this.evidence.add(marked('repeated_media', payload.bytes >= limits.largeToolBytes ? 'high' : 'warning',
            line, payload.bytes, prior));
        }
      }
      if (flags.externalMedia) {
        r.externalMedia += flags.externalMedia;
        this.warnings.add('external_media');
      }
      r.mediaBytes += mediaBytes;
      r.repeatedMediaBytes += repeatedMediaBytes;
      bucket.mediaBytes += mediaBytes;
      bucket.repeatedMediaBytes += repeatedMediaBytes;
      if (flags.compaction) {
        bucket.compactions++;
        this.checkpoints.add(format, line, time, bytes, mediaBytes, repeatedMediaBytes);
      }
      if (flags.notice) r.compactionNotices++;
      if (flags.output) {
        r.toolOutputs++;
        r.toolOutputBytes += bytes;
        bucket.toolOutputBytes += bytes;
        if (bytes >= limits.largeToolBytes) {
          r.largeToolOutputs++;
          this.evidence.add(marked('large_tool_output', 'high', line, bytes, { mediaBytes, repeatedMediaBytes }));
        }
      }
      r.toolCalls += calls.length;
      bucket.toolCalls += calls.length;
      for (const { kind, namespace, name, input } of calls) {
        let text;
        try { text = canonical(kind, namespace, name, input, refs); }
        catch (error) {
          if (error !== STRUCTURE && error !== BAD_JSON) throw error;
        }
        if (!text) {
          this.warnings.add('partial_arguments');
          r.unmatchedCalls++;
          continue;
        }
        const key = format + ':' + (await digest(encoder.encode(text))).join('.');
        const prior = this.calls.observe(key, line, this.warnings);
        if (prior) {
          r.repeatedCalls++;
          bucket.repeatedCalls++;
          this.evidence.add(marked('repeated_call', 'warning', line, bytes, prior));
        }
      }
    }

    finish() {
      this.checkpoints.close();
      const r = this.report;
      if (!r.lines || r.blank === r.lines) this.warnings.add('empty');
      else if (!r.recognized) this.warnings.add('unrecognized');
      r.totalFindings = this.evidence.total;
      r.findings.sort((a, b) => a.startLine - b.startLine || a.endLine - b.endLine);
      r.warnings = [...this.warnings];
      return r;
    }
  }

  function checkAbort(signal) {
    if (signal?.aborted) {
      const error = new Error('Analysis cancelled.');
      error.name = 'AbortError';
      throw error;
    }
  }

  async function analyze(source, options = {}) {
    const { signal, onProgress } = options;
    checkAbort(signal);
    const reader = new LineReader();
    const run = new Analysis();
    let pendingCR = false, consumed = 0;
    let lastYield = Date.now();
    for await (const chunk of source) {
      checkAbort(signal);
      if (Object.prototype.toString.call(chunk) !== '[object Uint8Array]') {
        throw new TypeError('Expected an iterable of Uint8Array chunks.');
      }
      for (let offset = 0; offset < chunk.length; offset += SLAB) {
        const block = chunk.subarray(offset, offset + SLAB);
        let start = 0;
        if (pendingCR) {
          if (block[0] === 10) start++;
          await run.line(reader, 1 + start);
          pendingCR = false;
        }
        for (let i = start; i < block.length; i++) {
          const b = block[i];
          if (b !== 10 && b !== 13) continue;
          if (i > start) await reader.append(block.subarray(start, i));
          if (b === 13 && i === block.length - 1) pendingCR = true;
          else {
            const paired = b === 13 && block[i + 1] === 10;
            if (paired) i++;
            await run.line(reader, paired ? 2 : 1);
          }
          start = i + 1;
        }
        if (start < block.length) await reader.append(block.subarray(start));
        consumed += block.length;
        onProgress?.(consumed);
        if (typeof document !== 'undefined' && Date.now() - lastYield >= 20) {
          await new Promise(resolve => setTimeout(resolve, 0));
          lastYield = Date.now();
        }
        checkAbort(signal);
      }
    }
    if (pendingCR || reader.size) await run.line(reader, pendingCR ? 1 : 0);
    if (!consumed) onProgress?.(0);
    checkAbort(signal);
    return run.finish();
  }

  const api = Object.freeze({ analyze, compare, limits });
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Turnbloat = api;
})(globalThis);
