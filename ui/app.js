(function () {
  'use strict';
  const { t, switchLanguage, language, el, icon, button, bytes, count, measure, lines,
    range, slot, format, kindName } = TurnbloatView;
  const { legend, makeProfile, bucketOf } = TurnbloatProfile;
  const { ranked, within, inspector, listPanel, totals, coverage } = TurnbloatDetails;
  const byId = id => document.getElementById(id);
  const main = byId('main'), dialog = byId('dialog');
  const state = { logs: [], active: 0, logScale: false };
  const active = () => state.logs[state.active];
  let comparison, profiles = [], job = null, noticeTimeout;

  function notify(message) {
    clearTimeout(noticeTimeout);
    byId('notice').textContent = message;
    noticeTimeout = setTimeout(() => { byId('notice').textContent = ''; }, 5200);
  }

  function modal(title, ...content) {
    dialog.replaceChildren(
      el('div', { class: 'dialog-head' }, el('h2', { id: 'dialog-title' }, title),
        button('close-dialog', t('关闭', 'Close'), () => dialog.close(), 'close', 'round', true)),
      ...content);
    dialog.showModal();
  }
  dialog.addEventListener('cancel', () => job?.abort());
  dialog.addEventListener('click', event => {
    if (!job && event.target === dialog) {
      const box = dialog.getBoundingClientRect();
      if (event.clientY < box.top || event.clientY > box.bottom ||
          event.clientX < box.left || event.clientX > box.right) dialog.close();
    }
  });

  function help() {
    const part = (title, ...paragraphs) => el('section', {}, el('h3', {}, title),
      paragraphs.map(p => el('p', {}, p)));
    const limits = Turnbloat.limits;
    modal(t('如何读懂日志', 'Reading a log'),
      el('div', { class: 'guide' },
        part(t('选择本地日志', 'Choose local logs'), t(
          '打开或拖入一至两份 UTF-8 JSONL，每行一条 Codex 或 Claude Code 记录。重新打开会替换现有日志。要保留 A 并添加 B，请选“对比”。示例由本地代码生成，用于演示各条规则。',
          'Open or drop one or two UTF-8 JSONL files, one Codex or Claude Code event per line. Opening replaces the current logs. Choose Compare to keep A and add B. Examples are generated locally to exercise the rules.'
        )),
        part(t('按行检查体积', 'Inspect bytes by line'), t(
          '横轴按原始行号排列，最多 ' + limits.buckets + ' 列。每列统计连续区段的完整字节，含换行和文件头。菱形表示该区段出现压缩标记。两份日志的纵轴量程相同，横轴分别按各自的行号排列。',
          'The horizontal axis follows original line numbers in up to ' + limits.buckets + ' columns. Each column counts adjacent lines including line endings and any BOM. Diamonds indicate compaction markers. Both logs share a byte scale, each with its own line axis.'
        ), t(
          '点击柱形或聚焦图表后用左右键切换区段，Home 和 End 跳到两端，Page Up 和 Page Down 跳十列。对数模式对整列高度使用 log₂(1 + 字节数)，内部颜色仍按实际占比分配。极小的非空柱至少显示 1.5 像素。',
          'Select a column, or focus the plot and use the arrow keys. Home and End jump to the edges. Page Up and Page Down move ten columns. Log mode scales total height by log₂(1 + bytes), retaining color proportions. Non-empty columns have a 1.5 px visibility floor.'
        )),
        part(t('识别重复与压缩', 'Read the evidence'), t(
          '媒体按去掉前缀和空白后的 Base64 文本计量，仅额外出现的相同负载计入重复。重复调用要求日志格式、命名空间、工具和规范化参数相同。历史快照中的调用不作为新增调用。',
          'Media bytes measure Base64 text without its prefix or whitespace. Matching copies after the first count as repeated media. Calls match by format, namespace, tool and normalized arguments. Calls in history snapshots are excluded from new calls.'
        ), t(
          '同类压缩标记相邻间隔不超过 ' + limits.clusterLines + ' 行或 ' + (limits.clusterMs / 1000) + ' 秒时归为一组。无可用时间只按行判断。工具结果行达到 ' + bytes(limits.largeToolBytes) + ' 时单列证据。记录只能提示相关性，无法证实卡顿原因、服务端行为或账单。',
          'Consecutive compaction markers of one format form a cluster within ' + limits.clusterLines + ' lines or ' + (limits.clusterMs / 1000) + ' seconds. Without timestamps only lines apply. Tool result lines from ' + bytes(limits.largeToolBytes) + ' are flagged. Logs cannot establish causes of slowdowns, server behavior or billing.'
        )),
        part(t('解析范围与隐私', 'Coverage and privacy'), t(
          '结构预算为 ' + bytes(limits.structureBytes) + '，超长字符串可能被缩短解析。媒体和调用各追踪 ' + count(limits.history) + ' 种，最多列出 ' + limits.findings + ' 条证据。请查看覆盖提示。',
          'Parsing uses a ' + bytes(limits.structureBytes) + ' structure budget and may shorten long strings. History tracks up to ' + count(limits.history) + ' distinct media and calls each. At most ' + limits.findings + ' findings are listed. Check coverage notes.'
        ), t(
          '只在当前页面分块处理你选定的文件。导出包含数值、行号、相对时间和检测类型，省略文件名和正文。汇总也可能透露使用模式，请在分享前检查。',
          'Only files you choose are processed in chunks on this page. Exports contain measurements, line numbers, relative timing and rule types. File names and content are omitted. Review usage patterns before sharing.'
        ))));
  }

  function pickCompare() {
    const option = (id, label, action, glyph) => button(id, label, () => {
      dialog.close();
      action();
    }, glyph, 'choice');
    modal(t('添加日志 B', 'Add log B'),
      el('p', {}, t('保留日志 A，按 B 减 A 比较总量。', 'Keep log A and compare B minus A.')),
      option('choose-b', t('选择 JSONL 文件', 'Choose JSONL file'), () => byId('compare-file').click(), 'open'),
      option('example-claude', t('使用 Claude Code 示例', 'Use Claude Code example'), () => load(['claude'], true), 'sample'),
      option('example-codex', t('使用 Codex 示例', 'Use Codex example'), () => load(['codex'], true), 'sample'));
  }
  function exportReport() {
    const report = comparison || state.logs[0].report;
    const link = el('a', { download: comparison ? 'turnbloat-compare.json' : 'turnbloat-report.json' });
    const output = new Blob([JSON.stringify(report, null, 2) + '\n'], { type: 'application/json' });
    const url = URL.createObjectURL(output);
    link.href = url;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function* slices(file) {
    const step = 512 * 1024;
    for (let offset = 0; offset < file.size; offset += step) {
      yield new Uint8Array(await file.slice(offset, offset + step).arrayBuffer());
    }
  }

  function describe(report, sample) {
    const data = { report, sample, focus: -1, bucketIndex: 0, filter: '', sort: 'kind' };
    data.focus = ranked(data)[0] ?? -1;
    if (data.focus >= 0) data.bucketIndex = bucketOf(report, report.findings[data.focus].endLine);
    return data;
  }

  async function load(inputs, append = false) {
    if (job || !inputs.length) return;
    clearTimeout(noticeTimeout);
    byId('notice').textContent = '';
    if (inputs.length > (append ? 1 : 2)) {
      notify(t('一次最多打开两份 JSONL。', 'Open at most two JSONL files at a time.'));
      return;
    }
    job = new AbortController();
    const { signal } = job;
    const progress = el('progress', { value: 0, max: 1, 'aria-label': t('已读字节', 'Bytes read') });
    const label = el('p', { class: 'progress-label' });
    const result = [];
    if (typeof inputs[0] !== 'string') {
      dialog.replaceChildren(el('h2', { id: 'dialog-title' }, t('正在本地分析', 'Analyzing locally')), label, progress,
        button('cancel', t('取消', 'Cancel'), () => job.abort(), null, 'choice'));
      dialog.showModal();
    }
    try {
      for (const input of inputs) {
        const sample = typeof input === 'string';
        const source = sample ? [new TextEncoder().encode(TurnbloatSamples[input]())] : slices(input);
        let last = -Infinity;
        const onProgress = n => {
          if (sample || (performance.now() - last < 75 && n < input.size)) return;
          last = performance.now();
          progress.max = Math.max(1, input.size);
          progress.value = n;
          label.textContent = slot(append ? 1 : result.length) + '    ' + bytes(n) + ' / ' + bytes(input.size);
        };
        onProgress(0);
        const report = await Turnbloat.analyze(source, { signal, onProgress });
        if (signal.aborted) return;
        result.push(describe(report, sample));
      }
      state.logs = append ? [state.logs[0], ...result] : result;
      state.active = 0;
      state.logScale = false;
      render();
      byId('live').textContent = t('本地分析完成。', 'Local analysis complete. ') +
        result.map(({ report }) => format(report.format) + ' ' + lines(report.lines)).join(', ');
    } catch (error) {
      if (!signal.aborted) notify(t(
        '无法读取或解析文件。请确认它是可访问的 UTF-8 JSONL 后重试。',
        'Could not read or parse this file. Check it is an accessible UTF-8 JSONL file and retry.'
      ));
    } finally {
      if (dialog.open) dialog.close();
      if (signal.aborted) notify(t('已取消，原有报告未变。', 'Canceled. Previous reports unchanged.'));
      job = null;
    }
  }

  function update(opts = {}) {
    const { active: index, logs } = state;
    const data = active();
    const focusId = document.activeElement?.id;
    const old = byId('rows');
    const keepScroll = old?.scrollTop;
    if (opts.list) {
      byId('list').replaceChildren(...listPanel(index, data, actions));
      if (keepScroll && opts.restore && byId('rows')) byId('rows').scrollTop = keepScroll;
    }
    const max = Math.max(1, ...logs.flatMap(item => item.report.buckets.map(b => b.bytes)));
    for (const [i, log] of logs.entries()) {
      const selected = index === i;
      byId('log-' + i).setAttribute('aria-pressed', String(selected));
      byId('figure-' + i).classList.toggle('active', selected);
      profiles[i]?.update({ data: log, active: selected, max, log: state.logScale });
    }
    byId('inspector').replaceChildren(...inspector(index, data, actions).filter(Boolean));
    const b = data.report.buckets[data.bucketIndex];
    byId('line-tools').hidden = !b;
    if (b) {
      const field = byId('line-number');
      field.max = data.report.lines;
      field.value = b.startLine;
      byId('previous-column').setAttribute('aria-disabled', String(data.bucketIndex === 0));
      byId('next-column').setAttribute('aria-disabled', String(data.bucketIndex === data.report.buckets.length - 1));
      byId('line-label').textContent = (logs.length > 1 ? slot(index) + ' ' : '') + t('行号', 'Line');
      byId('jump').title = t('查看区段 ', 'Inspect range ') + range(b);
    }
    const rows = byId('rows');
    if (rows) {
      for (const row of rows.querySelectorAll('.finding')) {
        row.setAttribute('aria-pressed', String(Number(row.dataset.finding) === data.focus));
      }
      const highlighted = byId('finding-' + data.focus);
      if (highlighted) {
        const y = highlighted.offsetTop;
        if (y < rows.scrollTop || y + highlighted.offsetHeight > rows.scrollTop + rows.clientHeight) {
          rows.scrollTop = Math.max(0, y - rows.clientHeight / 3);
        }
      }
    }
    if (focusId && byId(focusId) && document.activeElement !== byId(focusId)) {
      byId(focusId).focus({ preventScroll: true });
    }
    if (opts.announce && b) {
      const f = data.report.findings[data.focus];
      byId('live').textContent = slot(index) + ' ' + kindName(f && f.kind) + ' ' + range(f || b) + ' ' + bytes((f || b).bytes);
    }
  }

  function choose(index, bucketIndex, requested = '') {
    const data = state.logs[index];
    const b = data.report.buckets[bucketIndex];
    if (!b) return;
    const changed = index !== state.active;
    state.active = index;
    data.bucketIndex = bucketIndex;
    data.endpoint = null;
    const matches = within(data, b);
    const priority = matches.find(id => data.report.findings[id].kind === (requested || data.filter));
    data.focus = requested === 'raw' ? -1 : priority ?? matches[0] ?? -1;
    const scoped = Boolean(data.scope);
    data.scope = null;
    const reset = data.filter && data.focus >= 0 && data.report.findings[data.focus].kind !== data.filter;
    if (reset) data.filter = '';
    update({ list: changed || reset || scoped, announce: true });
  }
  function select(index, finding, fromList = false) {
    const data = state.logs[index];
    const f = data.report.findings[finding];
    const reset = data.filter && f.kind !== data.filter;
    if (reset) data.filter = '';
    state.active = index;
    data.focus = finding;
    data.endpoint = null;
    data.bucketIndex = bucketOf(data.report, f.endLine);
    update({ list: reset, announce: true });
    if (fromList) {
      const panel = byId('inspector');
      const box = panel.getBoundingClientRect();
      if (box.top < 0 || box.bottom > innerHeight) panel.scrollIntoView({ block: 'nearest' });
    }
  }
  function filter(kind, sort) {
    const data = active();
    if (kind !== data.filter) data.scope = null;
    data.filter = kind;
    data.sort = sort;
    const list = ranked(data);
    if (!list.includes(data.focus) && list.length) {
      data.focus = list[0];
      data.endpoint = null;
      data.bucketIndex = bucketOf(data.report, data.report.findings[data.focus].endLine);
    }
    update({ list: true, announce: true });
  }
  function jump(index, n, follow = false) {
    const data = state.logs[index];
    const i = bucketOf(data.report, n);
    if (follow && data.focus >= 0) {
      // Keep both endpoints of this finding available for a round trip.
      data.bucketIndex = i;
      data.endpoint = n;
      update();
      byId('line-number').value = n;
      byId('target-' + n)?.focus({ preventScroll: true });
      byId('live').textContent = slot(index) + ' ' + t('已选行号 ', 'Selected line ') + n;
      return;
    }
    const viaLink = byId('inspector').contains(document.activeElement);
    choose(index, i, 'raw');
    if (viaLink) byId('plot-' + index).focus({ preventScroll: true });
  }
  function limit(index, bucket, ids) {
    const data = state.logs[index];
    data.filter = '';
    data.scope = bucket ? { bucket, ids } : null;
    if (ids && !ids.includes(data.focus)) data.focus = ids[0];
    update({ list: true, announce: true });
    const target = byId('unlimit') || byId('related') || byId('finding-' + data.focus);
    target?.focus({ preventScroll: true });
  }
  const actions = { select, filter, jump, limit };

  function toolbar() {
    const two = state.logs.length === 2;
    const controls = state.logs.map(({ sample, report }, i) => {
      const tag = el('span', { class: 'badge' }, slot(i));
      const label = el('button', {
        class: 'log', type: 'button', id: 'log-' + i,
        'aria-pressed': String(i === state.active),
        onclick: () => {
          if (state.active !== i) { state.active = i; update({ list: true, announce: true }); }
        },
      }, tag, format(report.format), sample && el('span', { class: 'sample' }, t('示例', 'Example')));
      return el('div', { class: 'log-select' }, label,
        two && button('remove-' + i, t('移除日志 ', 'Remove log ') + slot(i),
          () => {
            state.logs.splice(i, 1);
            state.active = 0;
            render();
            byId('compare').focus();
          }, 'close', 'round', true));
    });
    return el('div', { class: 'toolbar' },
      el('div', { class: 'log-controls' }, controls, !two &&
        button('compare', t('对比', 'Compare'), pickCompare, 'add', 'outline', false, { 'aria-haspopup': 'dialog' })),
      el('div', { class: 'file-actions' },
        button('export', t('导出 JSON', 'Export JSON'), exportReport, 'download'),
        button('clear', t('清空日志', 'Clear logs'), () => {
          state.logs = [];
          state.active = 0;
          byId('live').textContent = '';
          render();
          byId('open').focus();
        }, 'clear', 'round', true)));
  }

  function figure(data, index) {
    const r = data.report;
    const two = state.logs.length === 2;
    const perBar = r.buckets[0]?.endLine || 0;
    const width = perBar > 1 ? t('，每列最多 ' + count(perBar) + ' 行', ', up to ' + lines(perBar) + ' per column') : '';
    const heading = el('div', { class: 'volume' },
      two && el('span', { class: 'badge' }, slot(index)),
      measure(r.bytes), el('span', { class: 'line-count' }, lines(r.lines) + width));
    if (r.buckets.length) profiles[index] = makeProfile(index, choose);
    return el('figure', { id: 'figure-' + index },
      el('figcaption', {}, heading, index === 0 ? legend() : el('span', { class: 'axis-note' },
        t('共用字节刻度，行号各自独立', 'Shared byte scale, independent line axes'))),
      profiles[index]?.plot || el('p', { class: 'blank-note' }, t('无记录可绘制。', 'No lines to display.')));
  }

  function chartTools() {
    const step = diff => () => choose(state.active, active().bucketIndex + diff);
    const nav = el('form', {
      id: 'line-tools', onsubmit: event => {
        event.preventDefault();
        jump(state.active, byId('line-number').valueAsNumber);
      },
    },
    button('previous-column', t('上一区段', 'Previous range'), step(-1), 'previous', 'round', true),
    el('label', { for: 'line-number', id: 'line-label' }, t('行号', 'Line')),
    el('input', { id: 'line-number', type: 'number', min: 1, required: true, inputmode: 'numeric' }),
    el('button', { type: 'submit', id: 'jump', 'aria-label': t('跳转到行', 'Go to line') }, icon('locate', 16)),
    button('next-column', t('下一区段', 'Next range'), step(1), 'next', 'round', true));
    const toggle = el('label', { class: 'log-toggle' },
      el('input', { id: 'log-scale', type: 'checkbox', checked: state.logScale,
        onchange: event => {
          state.logScale = event.target.checked;
          update();
        } }), t('对数刻度', 'Log scale'));
    return el('div', { class: 'chart-tools' }, nav,
      el('span', { id: 'keyboard-tip' }, t('点选柱形或用 ← → 切换区段', 'Select a column or use ← →')), toggle);
  }

  function render() {
    document.documentElement.lang = language();
    document.title = 'Turnbloat — ' + t('会话体积分析', 'Session size profiler');
    profiles.forEach(p => p.disconnect());
    profiles = [];
    comparison = state.logs.length === 2 ? Turnbloat.compare(...state.logs.map(item => item.report)) : null;
    const open = () => byId('open-file').click();
    byId('header').replaceChildren(el('header', { class: 'wrap' },
      el('h1', {}, el('img', { src: 'ui/mark.svg', alt: '', width: 38, height: 36 }), 'Turnbloat'),
      el('span', { class: 'purpose' }, t('会话体积分析', 'Session size profiler')),
      el('div', { class: 'header-actions' },
        el('span', { class: 'private' }, icon('shield', 16), t('仅本地处理', 'Local only')),
        button('guide', t('使用指南', 'Guide'), help, 'help', 'guide-button', false, { 'aria-haspopup': 'dialog' }),
        button('language', t('English', '中文'), () => {
          switchLanguage();
          render();
          byId('language').focus();
        }, 'lang'),
        button('open', t('打开 JSONL', 'Open JSONL'), open, 'open', 'primary'))));
    byId('drop').replaceChildren(icon('open', 36), t('松开以打开一至两份 JSONL', 'Drop to open one or two JSONL files'));
    byId('footer').replaceChildren(el('footer', { class: 'wrap' },
      el('span', {}, icon('shield', 15), t('文件留在本机。导出省略文件名和正文。', 'Files stay local. Exports omit names and content.')),
      el('span', {}, t('可拖入一至两份 JSONL', 'Drop one or two JSONL files to open'))));
    if (!state.logs.length) {
      main.replaceChildren(el('section', { class: 'empty' }, icon('open', 40),
        el('h2', {}, t('查看会话日志的体积变化', 'Inspect the size of a session log')),
        el('p', {}, t('拖入一至两份 Codex 或 Claude Code JSONL，或从示例开始。',
          'Drop one or two Codex or Claude Code JSONL logs, or start with an example.')),
        el('div', { class: 'empty-actions' },
          button('pick-log', t('打开 JSONL', 'Open JSONL'), open, 'open', 'primary'),
          button('sample-a', t('Codex 示例', 'Codex example'), () => load(['codex']), 'sample', 'outline'),
          button('sample-b', t('Claude Code 示例', 'Claude Code example'), () => load(['claude']), 'sample', 'outline'))));
      return;
    }
    const card = el('section', { class: 'workspace' + (comparison ? ' two' : ''),
      'aria-label': t('逐行体积剖面', 'Size by line') },
      el('div', { class: 'graphs' }, state.logs.map(figure), chartTools()),
      el('aside', { id: 'inspector', 'aria-label': t('所选证据', 'Selected evidence') }));
    main.replaceChildren(toolbar(), ...state.logs.map(coverage).filter(Boolean), card,
      el('div', { class: 'reports' }, el('section', { id: 'list' }),
        el('section', { id: 'summary' }, totals(state.logs, comparison))));
    update({ list: true });
  }

  for (const id of ['open-file', 'compare-file']) {
    const input = byId(id);
    input.addEventListener('change', () => {
      const files = Array.from(input.files);
      input.value = '';
      load(files, id === 'compare-file');
    });
  }
  const droppingFiles = event => Array.from(event.dataTransfer.types).includes('Files');
  window.addEventListener('dragover', event => {
    event.preventDefault();
    if (!dialog.open && droppingFiles(event)) {
      byId('drop').hidden = false;
      event.dataTransfer.dropEffect = 'copy';
    }
  });
  window.addEventListener('dragleave', event => {
    if (!event.relatedTarget) byId('drop').hidden = true;
  });
  window.addEventListener('drop', event => {
    event.preventDefault();
    byId('drop').hidden = true;
    if (!dialog.open && droppingFiles(event)) load(Array.from(event.dataTransfer.files));
  });

  if (!globalThis.Turnbloat || !globalThis.TurnbloatSamples) {
    main.textContent = t('缺少本地组件。请完整解压 Turnbloat 文件夹后打开 index.html。',
      'Local components missing. Extract the complete Turnbloat folder and open index.html.');
    return;
  }
  render();
  load(['codex']);
})();
