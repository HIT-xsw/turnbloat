/* Evidence is rendered from the bounded, content-free analyzer report. */
(function (root) {
  'use strict';
  const { t, el, icon, button, bytes, count, number, measure, line, lines,
    range, slot, kindName, warning } = root.TurnbloatView;

  const order = [
    'repeated_media', 'compact_cluster', 'large_tool_output', 'repeated_call',
    'compaction', 'malformed', 'skipped', 'unknown',
  ];
  function ranked(data, filter = data.filter, sort = data.sort, scope = data.scope) {
    const { findings } = data.report;
    const selected = findings.map((_, i) => i).filter(i =>
      (!filter || findings[i].kind === filter) && (!scope || scope.ids.includes(i)))
      .sort((a, b) => {
        const x = findings[a], y = findings[b];
        if (sort === 'line') return x.startLine - y.startLine;
        const priority = sort === 'kind' ? order.indexOf(x.kind) - order.indexOf(y.kind) : 0;
        const spread = f => f.firstLine ? f.endLine - f.firstLine : 0;
        return priority || y.bytes - x.bytes || spread(y) - spread(x) || x.startLine - y.startLine;
      });
    if (filter || sort !== 'kind') return selected;
    // Surface a representative of each issue before consecutive occurrences.
    const seen = new Set(), top = [], rest = [];
    for (const i of selected) {
      const kind = findings[i].kind;
      (seen.has(kind) ? rest : top).push(i);
      seen.add(kind);
    }
    return top.concat(rest);
  }
  function within(data, bucket) {
    // A compaction cluster spans unrelated lines. Associate it with its
    // endpoints only. Individual markers have their own evidence entries.
    const contains = n => n >= bucket.startLine && n <= bucket.endLine;
    return ranked(data, '', 'kind', null).filter(i => {
      const f = data.report.findings[i];
      return contains(f.startLine) || contains(f.endLine);
    });
  }
  function guidance(f) {
    if (f.kind === 'repeated_media') return t(
      '这段 Base64 与首处记录相同。这里仅统计这次重复的负载字节。可检查附件或历史快照是否反复写入。',
      'This Base64 payload matches the first occurrence. Only the extra payload is counted here. Check attachments and history snapshots.'
    );
    if (f.kind === 'compact_cluster') {
      const duration = f.durationMs == null ? '' : number(f.durationMs / 1000, 2) + t(' 秒内', ' s');
      return t(
        duration + '共 ' + count(f.count) + ' 个压缩标记。相邻标记相隔不超过 20 行或 120 秒。请检查这段记录是否重复包含历史内容。',
        count(f.count) + ' markers' + (duration && ' over ' + duration) +
        '. Each gap is at most 20 lines or 120 seconds. Check for repeated history in this span.'
      );
    }
    if (f.kind === 'repeated_call') return t(
      '工具名、命名空间和规范化参数与首处相同。请结合上下文判断是正常轮询还是重复重试。',
      'The tool, namespace and normalized arguments match an earlier call. Check for expected polling or redundant retries.'
    );
    if (f.kind === 'large_tool_output') return t(
      '工具结果所在行达到 64 KiB，包含 JSON 封装。可检查工具输出是否需要分页、过滤或截断。',
      'The tool result line reaches 64 KiB, including JSON framing. Check whether filtering or paging could reduce the output.'
    );
    if (f.kind === 'compaction') {
      const gap = f.gapLines == null ? '' :
        count(f.gapLines) + t(' 行', ' lines') + (f.gapMs == null ? '' : ' / ' + number(f.gapMs / 1000, 2) + ' s');
      return t(
        (gap ? '与上个同类标记相隔 ' + gap + '。' : '') + '这里只能确认日志中的压缩标记，无法判断服务端是否执行压缩。',
        (gap ? 'Previous marker gap of ' + gap + '. ' : '') + 'A marker in the log cannot establish what happened on the server.'
      );
    }
    if (f.kind === 'malformed') return f.reason === 'invalid_utf8' ? warning('invalid_utf8') : t(
      '该行无法解析为 JSON。请检查截断、换行及编码，确保每行都是完整记录。',
      'Invalid JSON. Check for truncation or encoding errors. Each line should contain one complete record.'
    );
    if (f.kind === 'skipped') return f.reason === 'complex_record' ? warning(f.reason) : t(
      '该行超出结构预算，保留行字节，事件统计不完整。', 'This line exceeds the structure budget. Its bytes are included but event totals may be incomplete.'
    );
    return t('这是有效 JSON，未识别为支持的会话事件。请检查日志版本和来源。',
      'Valid JSON with an unrecognized event structure. Check the log version and source.');
  }
  const units = code => code === 'repeated_media' ? t('额外的 Base64 负载', 'Extra Base64 payload')
    : code === 'compact_cluster' ? t('仅计压缩标记行', 'Marker lines only')
    : t('完整行字节', 'Whole line bytes');

  function inspector(index, data, actions) {
    const { report, focus, bucketIndex } = data;
    const b = report.buckets[bucketIndex];
    const f = report.findings[focus];
    const item = f || b;
    const badge = el('span', { class: 'badge' }, slot(index));
    if (!item) return [el('h2', {}, badge, t('空日志', 'Empty log')), el('p', {}, warning('empty'))];

    const head = el('h2', {}, icon(f ? f.kind : 'bucket', 22),
      f ? kindName(f.kind) : range(b), badge);
    const value = el('div', { class: 'evidence-value' }, measure(item.bytes));
    const raw = el('div', { class: 'raw' }, item.bytes >= 1024 && count(item.bytes) + ' B', el('span', {}, units(f && f.kind)));
    const matches = within(data, b);
    if (!f) {
      const rows = [
        [t('媒体负载', 'Media payload'), measure(b.mediaBytes)],
        [t('其中重复', 'Repeated portion'), measure(b.repeatedMediaBytes)],
        [t('工具结果行', 'Tool result lines'), measure(b.toolOutputBytes)],
        [t('工具调用', 'Tool calls'), count(b.toolCalls)],
        [t('压缩标记', 'Compaction markers'), count(b.compactions)],
      ];
      return [
        head, value, raw, el('dl', { class: 'bucket-metrics' },
          rows.flatMap(([label, amount]) => [el('dt', {}, label), el('dd', {}, amount)])),
        matches.length ? button('show-evidence', t('查看区段证据', 'View evidence') + ' (' + matches.length + ')',
          () => actions.limit(index, b, matches), 'locate', 'light-button') :
          el('p', { class: 'quiet' }, t('本区段没有列出的证据。', 'No evidence listed for this range.')),
      ];
    }
    const paired = f.firstLine && f.firstLine !== f.endLine || f.startLine !== f.endLine;
    const location = data.endpoint >= b.startLine && data.endpoint <= b.endLine &&
      [f.firstLine, f.startLine, f.endLine].includes(data.endpoint) ? data.endpoint : f.endLine;
    const point = (n, name) => button('target-' + n, name + ' ' + line(n),
      () => actions.jump(index, n, paired), null, 'point-link', false,
      paired ? { 'aria-pressed': String(n === location) } : {});
    const links = f.firstLine === f.endLine ? [point(f.endLine, t('同一行', 'Same line'))] : f.firstLine ?
      [point(f.firstLine, t('首次', 'First')), icon('arrow'), point(f.endLine, t('重复', 'Repeat'))] :
      f.startLine !== f.endLine ?
        [point(f.startLine, t('起点', 'Start')), icon('arrow'), point(f.endLine, t('终点', 'End'))] :
        [point(f.startLine, t('查看行', 'Inspect'))];
    const list = ranked(data);
    const position = list.indexOf(focus);
    const step = diff => () => actions.select(index, list[(position + list.length + diff) % list.length]);
    return [
      head, value, raw,
      el('div', { class: 'line-links' }, links),
      el('p', { class: 'explanation' }, guidance(f)),
      f.repeatedMediaBytes > 0 && el('div', { class: 'inline-note' },
        t('其中重复媒体 ', 'Repeated media included '), measure(f.repeatedMediaBytes)),
      f.startLine === f.endLine && !data.scope && matches.length > 1 &&
        button('related', range(b) + '  /  ' + bytes(b.bytes) + '  /  ' + matches.length + t(' 条证据', ' findings'),
          () => actions.limit(index, b, matches), 'bucket', 'related'),
      data.scope && button('unlimit', t('返回全部证据', 'Show all findings'), () => actions.limit(index), 'close', 'related'),
      el('div', { class: 'evidence-nav' },
        el('span', {}, t('证据 ', 'Finding ') + (position + 1) + ' / ' + list.length),
        list.length > 1 && button('previous-finding', t('上一条证据', 'Previous finding'), step(-1), 'previous', 'nav-key', true),
        list.length > 1 && button('next-finding', t('下一条证据', 'Next finding'), step(1), 'next', 'nav-key', true)),
    ];
  }

  function chooser(id, label, entries, value, onChange) {
    return el('select', {
      id, 'aria-label': label, title: label, onchange: event => onChange(event.target.value),
    }, entries.map(([code, name]) => el('option', { value: code, selected: code === value }, name)));
  }

  function listPanel(index, data, actions) {
    const { report, filter, sort } = data;
    const indices = ranked(data);
    const options = order.filter(kind => report.findings.some(f => f.kind === kind));
    const tools = el('div', { class: 'list-header' },
      el('h2', { id: 'evidence-heading' }, t('证据', 'Findings'),
        el('span', { class: 'counter' }, indices.length)),
      report.findings.length > 0 && el('div', { class: 'filters' },
        chooser('filter', t('按类别筛选', 'Filter by type'),
          [['', t('全部类型', 'All types')], ...options.map(kind => [kind, kindName(kind)])],
          filter, kind => actions.filter(kind, sort)),
        chooser('sort', t('排序方式', 'Sort by'),
          [['kind', t('各类优先', 'Highlights')], ['line', t('按行号', 'By line')], ['size', t('按体积', 'By size')]],
          sort, option => actions.filter(filter, option))));
    if (!indices.length) return [tools, el('p', { class: 'blank-note' },
      report.recognized ? t('未命中检测规则。可选择图中任意一列查看该区段。',
        'No rules matched. Select a column to inspect the line range.') :
        t('未识别会话事件。请查看覆盖提示。', 'No session events recognized. Review the coverage notes.'))];
    const columns = el('div', { class: 'columns' },
      el('span', {}, t('类型', 'Type')),
      el('span', {}, t('行号', 'Lines')),
      el('span', {}, t('体积', 'Size')));
    const rows = indices.map(id => {
      const f = report.findings[id];
      const label = el('span', { class: 'finding-type' },
        el('span', { class: 'glyph ' + f.kind }, icon(f.kind, 17)), kindName(f.kind),
        f.count > 1 && el('span', { class: 'repeat-count' }, '×' + f.count));
      return el('button', {
        type: 'button', id: 'finding-' + id, class: 'finding', 'data-finding': id,
        'aria-pressed': String(data.focus === id), onclick: () => actions.select(index, id, true),
      }, label, el('span', { class: 'range' }, range(f)), measure(f.bytes), icon('next', 14));
    });
    if (data.scope) tools.append(button('clear-limit', range(data.scope.bucket) + ' ×',
      () => actions.limit(index), null, 'outline', false, { 'aria-label': t('取消区段筛选', 'Clear range filter') }));
    return [tools, columns, el('div', { class: 'rows', id: 'rows', role: 'group', 'aria-labelledby': 'evidence-heading' }, rows),
      el('p', { class: 'fine-print' }, t(
        '同一行可以命中多条规则。重复媒体只计额外负载，其他证据按对应整行统计。',
        'Rules can overlap. Repeated media counts extra payload only. Other findings use whole matching lines.'
      ))];
  }

  function totals(all, comparison) {
    const two = all.length === 2;
    const groups = [
      [
        ['bytes', t('文件字节', 'File size')],
        ['lines', t('总行数', 'Lines')],
        ['recognized', t('识别记录', 'Recognized records')],
        ['mediaBytes', t('媒体负载', 'Media payload')],
        ['repeatedMediaBytes', t('其中重复', 'Repeated portion')],
        ['toolOutputBytes', t('工具结果行体积', 'Tool result bytes')],
        ['repeatedCalls', t('重复调用', 'Repeated calls')],
        ['compactions', t('压缩标记', 'Compaction markers')],
        ['compactClusters', t('密集标记组', 'Marker clusters')],
      ],
      [
        ['mediaCount', t('媒体出现次数', 'Media occurrences')],
        ['repeatedMediaCount', t('额外副本数', 'Extra copies')],
        ['toolCalls', t('工具调用', 'Tool calls')],
        ['unmatchedCalls', t('未判重调用', 'Calls not compared')],
        ['toolOutputs', t('工具结果行数', 'Tool result rows')],
        ['largeToolOutputs', t('大型结果行数', 'Large result rows')],
        ['compactionBytes', t('标记行体积', 'Marker bytes')],
        ['compactionMediaBytes', t('标记中的媒体', 'Media in markers')],
        ['compactionRepeatedMediaBytes', t('标记中的副本', 'Copies in markers')],
        ['compactionNotices', t('压缩通知', 'Compaction notices')],
        ['records', t('有效 JSON', 'Parsed records')],
        ['totalFindings', t('命中规则总数', 'All findings')],
        ['unknown', t('未知记录', 'Unknown records')],
        ['malformed', t('解析失败', 'Parse failures')],
        ['skipped', t('跳过的行', 'Skipped lines')],
        ['projected', t('精简解析行', 'Shortened lines')],
        ['blank', t('空白行', 'Blank lines')],
        ['invalidUtf8', t('无效 UTF-8', 'Invalid UTF-8')],
        ['invalidMedia', t('无效媒体', 'Invalid media')],
        ['unknownBlocks', t('未识别的内容块', 'Unknown content blocks')],
        ['externalMedia', t('外部媒体引用', 'External media references')],
        ['largestLineBytes', t('最大单行', 'Largest line')],
      ],
    ];
    function table(group) {
      const headings = [t('指标', 'Metric'), 'A', 'B', t('差值 B − A', 'B − A')];
      return el('table', { class: 'totals', 'aria-label': t('日志统计', 'Log totals') },
        two && el('thead', {}, el('tr', {}, headings.map(label => el('th', { scope: 'col' }, label)))),
        el('tbody', {}, group.filter(([key]) => all.every(d => Number.isFinite(d.report[key]))).map(([key, name]) => {
          const size = /bytes$/i.test(key);
          const delta = two && (comparison.delta[key] ?? all[1].report[key] - all[0].report[key]);
          return el('tr', { 'data-metric': key }, el('th', { scope: 'row' }, name),
            all.map(d => el('td', {}, measure(d.report[key], size))),
            two && el('td', { class: 'delta' }, Number.isFinite(delta) ? measure(delta, size, true) : '—'));
        })));
    }
    return [
      el('h2', {}, two ? t('日志对比', 'Comparison') : t('日志汇总', 'Log totals')),
      table(groups[0]),
      el('details', { id: 'more-stats' },
        el('summary', {}, t('更多统计与解析覆盖', 'More totals and coverage')), table(groups[1])),
      el('p', { class: 'fine-print' }, t(
        '工具结果按整行计量，可能包含媒体。字节数不能换算为 token 用量或费用。',
        'Tool result lines may include media. File bytes cannot establish token use or cost.'
      )),
    ];
  }

  function coverage(data, index) {
    const r = data.report;
    if (!r.warnings.length) return null;
    const totals = [
      ['malformed', t('解析失败', 'malformed')], ['unknown', t('未知', 'unknown')],
      ['skipped', t('跳过', 'skipped')], ['projected', t('精简解析', 'shortened')],
    ].filter(([key]) => r[key]).map(([key, label]) => count(r[key]) + ' ' + label);
    return el('details', { class: 'coverage', open: !r.recognized },
      el('summary', {}, icon('alert', 17), slot(index) + ' ' + t('解析覆盖提示', 'Coverage notes') +
        (totals.length ? '   ' + totals.join(' / ') : ' (' + r.warnings.length + ')')),
      el('ul', {}, r.warnings.map(code => el('li', {}, warning(code)))));
  }
  root.TurnbloatDetails = Object.freeze({ ranked, within, inspector, listPanel, totals, coverage });
})(globalThis);
