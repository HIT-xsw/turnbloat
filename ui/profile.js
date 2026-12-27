/* SVG line-order profile. A and B always share their byte scale. */
(function (root) {
  'use strict';
  const { el, svg, t, bytes, count, range, line, slot, format } = root.TurnbloatView;

  function axis(max, log) {
    if (log) {
      const end = Math.max(3, Math.ceil(Math.log2(max) / 3) * 3);
      return {
        tick: [0, 2 ** (end / 3), 2 ** (end * 2 / 3), 2 ** end],
        fraction: n => Math.log2(n + 1) / Math.log2(2 ** end + 1),
      };
    }
    const power = 2 ** Math.max(0, Math.floor(Math.log2(max / 3)));
    const step = Math.max(1, Math.ceil(Math.ceil(max / power / 3 * 4) * power / 4));
    return {
      tick: [0, step, step * 2, step * 3],
      fraction: n => n / (step * 3),
    };
  }

  function describe(bucket) {
    return range(bucket) + '   ' + bytes(bucket.bytes);
  }
  const bucketOf = (report, lineNumber) => report.buckets.findIndex(
    b => b.startLine <= lineNumber && b.endLine >= lineNumber
  );

  function legend() {
    const entries = [
      ['base', t('其他字节', 'Other bytes')],
      ['media', t('首次媒体', 'First media')],
      ['copy', t('重复媒体', 'Repeated media')],
      ['marker', t('压缩标记', 'Compaction')],
    ];
    return el('div', { class: 'legend' }, entries.map(([style, label]) =>
      el('span', {}, el('i', { class: style }), label)));
  }

  function makeProfile(index, choose) {
    const cursor = svg('g', { class: 'hover-cursor', visibility: 'hidden', 'aria-hidden': true });
    const canvas = svg('svg', {
      'aria-hidden': true, width: '100%', height: '100%', preserveAspectRatio: 'none',
    });
    const plot = el('div', {
      class: 'plot', id: 'plot-' + index, role: 'slider', tabindex: '0',
      'aria-orientation': 'horizontal', 'aria-valuemin': '1', 'aria-describedby': 'keyboard-tip',
    }, canvas);
    let params, cell, left, floor, width;
    let current = -1;

    function render() {
      if (!params || !plot.isConnected || plot.clientWidth === 0) return;
      const { data, active, max, log } = params;
      const { report, focus, bucketIndex } = data;
      const { buckets } = report;
      const finding = active && report.findings[focus];
      const selected = active && buckets[bucketIndex];
      const n = buckets.length;
      if (!n) return;

      plot.setAttribute('aria-label', slot(index) + ' ' + format(report.format) + t(' 字节剖面', ' byte profile'));
      plot.setAttribute('aria-valuemax', n);
      plot.setAttribute('aria-valuenow', bucketIndex + 1);
      plot.setAttribute('aria-valuetext', describe(buckets[bucketIndex]));
      width = plot.clientWidth;
      const height = plot.clientHeight;
      const scale = axis(max, log);
      const small = width < 550;
      const top = 35;
      left = small ? 55 : 68;
      floor = height - 34;
      const right = width - 15;
      const chartHeight = floor - top;
      cell = (right - left) / n;
      const bar = Math.min(cell * (cell < 6 ? 0.82 : 0.74), 66);
      const x = i => left + (i + 0.5) * cell;
      const y = value => floor - Math.max(value ? 1.5 : 0, chartHeight * scale.fraction(value));

      canvas.setAttribute('viewBox', [0, 0, width, height].join(' '));
      const items = [];
      const add = (tag, attrs, ...children) => items.push(svg(tag, attrs, ...children));
      for (const tick of scale.tick) {
        const py = y(tick);
        add('line', { class: tick ? 'gridline' : 'axis', x1: left, x2: right, y1: py, y2: py });
        add('text', { x: left - 9, y: py + 4, 'text-anchor': 'end' }, tick ? bytes(tick) : '0');
      }
      const labels = Math.max(1, Math.min(n, Math.floor((right - left) / (report.lines > 9999 ? 105 : 74)) + 1));
      for (let j = 0; j < labels; j++) {
        const i = labels === 1 ? 0 : Math.round(j * (n - 1) / (labels - 1));
        const last = j === labels - 1;
        const label = last && labels > 1 ? buckets[i].endLine : buckets[i].startLine;
        add('text', {
          x: x(i), y: floor + 28, 'text-anchor': last && cell < 52 ? 'end' : 'middle',
        }, line(label));
      }

      if (selected) {
        const start = finding ? bucketOf(report, finding.startLine) : bucketIndex;
        const end = finding ? bucketOf(report, finding.endLine) : bucketIndex;
        const pad = Math.max((12 - cell) / 2, 0);
        add('rect', { class: 'selection', x: left + start * cell - pad, y: top - 8,
          width: (end - start + 1) * cell + pad * 2, height: chartHeight + 9, rx: 2 });
      }

      for (const [i, b] of buckets.entries()) {
        // The media payload fits inside the serialized line bytes. Tool output
        // is a separate, potentially overlapping measurement, so never stack it.
        const total = floor - y(b.bytes);
        const copy = b.repeatedMediaBytes || 0;
        const parts = [b.bytes - b.mediaBytes, b.mediaBytes - copy, copy];
        let accumulated = 0;
        const column = svg('g', { 'data-bucket': i });
        for (const [part, value] of parts.entries()) {
          if (value <= 0) continue;
          const extent = total * value / b.bytes;
          accumulated += extent;
          column.append(svg('rect', {
            class: ['base', 'media', 'copy'][part], x: x(i) - bar / 2, width: bar,
            y: floor - accumulated, height: extent,
          }));
        }
        if (b.compactions) {
          const r = Math.min(4, Math.max(2, cell * 0.47));
          column.append(svg('path', {
            class: 'marker', d: 'M' + x(i) + ' ' + (floor + 8 - r) + 'l' + r + ' ' + r +
              ' -' + r + ' ' + r + ' -' + r + ' -' + r + 'Z',
          }));
        }
        items.push(column);
      }

      if (selected) {
        const from = finding && (finding.firstLine || finding.startLine);
        const to = finding && finding.endLine;
        const paired = from && from !== to;
        const leftIndex = paired ? bucketOf(report, from) : bucketIndex;
        const rightIndex = paired ? bucketOf(report, to) : bucketIndex;
        const x1 = x(leftIndex);
        const x2 = x(rightIndex);
        const both = x1 !== x2;
        const label = paired ? line(from) + (finding.firstLine ? ' → ' : ' – ') + line(to)
          : finding ? range(finding) : range(selected);
        const cap = 15;
        if (both) add('line', { class: 'link', x1, x2, y1: cap, y2: cap });
        for (const i of new Set([leftIndex, rightIndex])) {
          const anchor = y(buckets[i].bytes);
          add('line', { class: 'stem', x1: x(i), x2: x(i), y1: cap, y2: anchor });
          add('circle', { class: 'point' + (i === bucketIndex ? ' selected' : ''), cx: x(i), cy: anchor, r: 4 });
        }
        const w = 15 + label.length * 6.8;
        const center = Math.max(w / 2, Math.min(width - w / 2, (x1 + x2) / 2));
        add('rect', { x: center - w / 2, y: cap - 11, width: w, height: 22, rx: 6, class: 'tag' });
        add('text', { x: center, y: cap + 4, 'text-anchor': 'middle', class: 'tag-label' }, label);
      }
      hideHover();
      canvas.replaceChildren(...items, cursor);
    }

    function indexAt(event) {
      const local = event.clientX - plot.getBoundingClientRect().left - left;
      return Math.max(0, Math.min(params.data.report.buckets.length - 1, Math.floor(local / cell)));
    }
    function hideHover() {
      current = -1;
      cursor.setAttribute('visibility', 'hidden');
    }
    function hover(event) {
      if (!params || event.pointerType === 'touch') return;
      const i = indexAt(event);
      if (i === current) return;
      current = i;
      const x = left + cell * (i + 0.5);
      const b = params.data.report.buckets[i];
      const label = describe(b);
      const w = Math.min(width - 6, 18 + label.length * 6.6);
      const center = Math.max(w / 2, Math.min(width - w / 2, x));
      cursor.replaceChildren(
        svg('line', { x1: x, x2: x, y1: 28, y2: floor, class: 'guide' }),
        svg('rect', { x: center - w / 2, y: 32, width: w, height: 24, rx: 6, class: 'tag' }),
        svg('text', { x: center, y: 48, class: 'tag-label', 'text-anchor': 'middle' }, label)
      );
      cursor.setAttribute('visibility', 'visible');
    }

    plot.addEventListener('pointermove', hover);
    plot.addEventListener('pointerleave', hideHover);
    plot.addEventListener('click', event => {
      if (params) choose(index, indexAt(event), event.target.classList.contains('marker') ? 'compaction' : '');
    });
    plot.addEventListener('keydown', event => {
      if (!params || event.altKey || event.ctrlKey || event.metaKey) return;
      const { bucketIndex, report } = params.data;
      const last = report.buckets.length - 1;
      const keys = {
        ArrowRight: bucketIndex + 1, ArrowUp: bucketIndex + 1,
        ArrowLeft: bucketIndex - 1, ArrowDown: bucketIndex - 1,
        PageDown: bucketIndex - 10, PageUp: bucketIndex + 10,
        Home: 0, End: last, Enter: bucketIndex, ' ': bucketIndex,
      };
      if (Object.hasOwn(keys, event.key)) {
        event.preventDefault();
        choose(index, Math.max(0, Math.min(last, keys[event.key])));
      }
    });

    const observer = new ResizeObserver(render);
    observer.observe(plot);
    return {
      plot,
      update(options) { params = options; render(); },
      disconnect() { observer.disconnect(); },
    };
  }
  root.TurnbloatProfile = Object.freeze({ makeProfile, legend, bucketOf });
})(globalThis);
