/* View primitives. All strings, including report fields, enter the DOM as text. */
(function (root) {
  'use strict';

  let chinese = /^zh\b/i.test(navigator.language);
  const t = (zh, en) => chinese ? zh : en;
  const language = () => t('zh-CN', 'en');
  const switchLanguage = () => { chinese = !chinese; };

  function node(element, attrs, children) {
    for (const [key, val] of Object.entries(attrs || {})) {
      if (val == null || val === false) continue;
      if (key.startsWith('on')) element.addEventListener(key.slice(2), val);
      else element.setAttribute(key, val === true && !key.startsWith('aria-') ? '' : val);
    }
    for (const child of children.flat()) {
      if (child != null && child !== false) element.append(child);
    }
    return element;
  }
  const el = (tag, attrs, ...children) => node(document.createElement(tag), attrs, children);
  const svg = (tag, attrs, ...children) =>
    node(document.createElementNS('http://www.w3.org/2000/svg', tag), attrs, children);

  const paths = {
    shield: 'M12 2 3.5 5.7v5.2c0 5.2 3.4 9 8.5 11.1 5.1-2.1 8.5-5.9 8.5-11.1V5.7ZM8.3 11.8l2.6 2.7 5-5.2',
    open: 'M3 19v-7M3 12V5h7l2.4 3H21v3M3 19h16.5l2-8H5.4Z',
    upload: 'M12 16V3m-5 5 5-5 5 5M3 14v5a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-5',
    download: 'M12 3v13m-5-5 5 5 5-5M3 14v5a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-5',
    help: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M9 9a3 3 0 1 1 5 2.2c-1.3 1.1-2 1.2-2 3.1M12 17.5h.01',
    lang: 'M2 5h12M8 2v3M11.5 5Q10 13 3 16m2-8c1 3 3 5.5 6.5 7.5M12 21l5-12 5 12m-8-4h6',
    compare: 'M3 6h16m-4-4 4 4-4 4M21 18H5m4-4-4 4 4 4',
    add: 'M5 12h14M12 5v14',
    close: 'M6 6l12 12m0-12L6 18',
    clear: 'M3 6h18m-16 0 1 15h12l1-15M9 6V3h6v3M10 10v7m4-7v7',
    previous: 'm14.5 6-6 6 6 6',
    next: 'm9.5 6 6 6-6 6',
    down: 'm6 9 6 6 6-6',
    locate: 'M2 12h5m10 0h5M12 2v5m0 10v5M20 12a8 8 0 1 1-16 0 8 8 0 0 1 16 0',
    sort: 'M4 5h12M4 11h8M4 17h4m9-7v10m-4-4 4 4 4-4',
    repeated_media: 'M9 9h12v12H9zM5.5 15.5H3V3h12v2.5M9 18l3.5-3.5 3 3 2-2L21 19',
    repeated_call: 'M4 11V9a4 4 0 0 1 4-4h12l-3-3m3 3-3 3m3 5v2a4 4 0 0 1-4 4H4l3 3m-3-3 3-3',
    compaction: 'm3 12 9-9 9 9-9 9ZM8.5 12h7',
    compact_cluster: 'M3 6h18M3 18h18M4 11.9l3-3 3 3-3 3ZM14 11.9l3-3 3 3-3 3Z',
    large_tool_output: 'M3 5h18v14H3zm4 4 3 3-3 3m6 0h4',
    alert: 'M12 3 2 21h20L12 3Zm0 6v5m0 3h.01',
    bucket: 'M4 20v-8m5 8V4m5 16V9m5 11V6',
    sample: 'M6 3h8l5 5v13H6zM14 3v5h5M9 12h7m-7 4h5',
    check: 'm5 12 4 4L19 6',
    arrow: 'M3 12h18m-6-6 6 6-6 6',
  };
  function icon(name, size = 18) {
    return svg('svg', {
      'aria-hidden': true, viewBox: '0 0 24 24', width: size, height: size,
      stroke: 'currentColor', fill: 'none', 'stroke-width': 1.8,
      'stroke-linecap': 'round', 'stroke-linejoin': 'round',
    }, svg('path', { d: paths[name] || paths.alert }));
  }
  function button(id, label, onclick, pictogram, className = '', compact = false, attrs = {}) {
    return el('button', {
      id, type: 'button', class: className, onclick,
      'aria-label': compact ? label : null, title: compact ? label : null, ...attrs,
    }, pictogram && icon(pictogram), !compact && el('span', { class: 'button-label' }, label));
  }

  const count = value => value.toLocaleString('en-US');
  const number = (value, digits) => value.toLocaleString('en-US', { maximumFractionDigits: digits });
  function bytes(value) {
    const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
    const step = Math.min(units.length - 1, Math.floor(Math.log2(Math.max(1, Math.abs(value))) / 10));
    const n = value / 1024 ** step;
    const digits = step === 0 ? 0 : Math.abs(n) < 10 ? 2 : 1;
    return number(n, digits) + ' ' + units[step];
  }
  function measure(value, size = true, delta = false) {
    const sign = value < 0 ? '−' : delta && value > 0 ? '+' : '';
    const amount = size ? bytes(Math.abs(value)) : count(Math.abs(value));
    return el('span', {
      class: 'measure',
      title: sign + count(Math.abs(value)) + (size ? ' B' : ''),
    }, sign + amount);
  }
  const line = value => 'L' + count(value);
  const lines = n => count(n) + t(' 行', n === 1 ? ' line' : ' lines');
  const range = item => item.startLine === item.endLine ? line(item.startLine)
    : line(item.startLine) + '–' + line(item.endLine);
  const slot = i => i === 0 ? 'A' : 'B';
  const format = kind => ({
    codex: 'Codex', claude: 'Claude Code', mixed: t('混合格式', 'Mixed'),
  })[kind] || t('未识别', 'Unrecognized');
  const kindName = code => ({
    repeated_media: t('重复媒体', 'Repeated media'),
    compact_cluster: t('密集压缩标记', 'Compaction cluster'),
    repeated_call: t('重复工具调用', 'Repeated call'),
    large_tool_output: t('大型工具结果', 'Large tool result'),
    compaction: t('压缩标记', 'Compaction marker'),
    malformed: t('解析失败', 'Parse failure'),
    skipped: t('跳过的行', 'Skipped line'),
    unknown: t('未知记录', 'Unknown record'),
  })[code] || t('区段详情', 'Line details');

  const warning = code => ({
    empty: t('文件为空。请选择包含会话事件的 JSONL。', 'Empty file. Choose a JSONL log containing session events.'),
    unrecognized: t('没有识别出会话事件。请使用 Codex 或 Claude Code 的原始 JSONL。', 'No session events recognized. Choose an original Codex or Claude Code JSONL log.'),
    malformed: t('部分行无法解析，已计入总字节。', 'Unparseable lines still contribute to the file size.'),
    invalid_utf8: t('发现无效 UTF-8。请检查源文件编码。', 'Invalid UTF-8 found. Check the file encoding.'),
    invalid_media: t('部分内嵌 Base64 格式无效，已排除这些负载。', 'Malformed inline Base64 payloads were excluded.'),
    skipped: t('跳过的行仅统计行号和文件字节。', 'Skipped lines contribute only to line and byte counts.'),
    unknown: t('部分 JSON 记录的结构未知，事件统计可能偏低。', 'Unknown JSON records can lead to event undercounts.'),
    mixed: t('同一文件包含两种会话格式。', 'Both session formats occur in this file.'),
    bounded_history: t('历史记录达到容量上限，更早的重复项可能漏计。', 'History limit reached. Some earlier duplicates may be missed.'),
    truncated_findings: t('列出的证据条数已达上限。请同时查看汇总。', 'Evidence list capped. See totals for the whole file.'),
    complex_record: t('有记录嵌套过深或结构过宽。', 'Some records are too deeply nested or complex.'),
    projected: t('超长行使用精简结构解析。原始行字节和媒体负载仍可计量。', 'Long lines parsed with shortened strings. Original line and media payload sizes are still measured.'),
    partial_arguments: t('部分工具参数缺失、格式不完整或无法可靠比较，这些调用不计入重复次数。', 'Missing, malformed or ambiguous arguments were excluded from repeat detection.'),
    unknown_content: t('发现不支持的消息内容块，已保留同行中能识别的部分。', 'Unsupported content blocks were excluded. Other known blocks on those lines were still analyzed.'),
    external_media: t('部分媒体只有外部引用。未读取外部文件，对应占位符不计入内嵌负载。', 'External media were not opened. Referenced placeholders are excluded from inline payloads.'),
  })[code] || t('部分记录无法完整分析。', 'Some records could not be fully analyzed.');

  root.TurnbloatView = Object.freeze({
    language, switchLanguage, t, el, svg, icon, button, count, number, bytes,
    measure, line, lines, range, slot, format, kindName, warning,
  });
})(globalThis);
