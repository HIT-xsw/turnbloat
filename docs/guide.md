# Measuring a transcript · 会话体积测量指南

[English README](../README.md) · [中文说明](../README.zh-CN.md)

## Reproduce a finding · 复现一次重复

The first fixture contains a Base64 payload on line 9 and copies inside later checkpoints. Open the local page, click a repeated-media finding, and follow its **First** and **Repeat** buttons. The detail panel shows extra encoded bytes. The chart above shows the entire row. Cross-check with the CLI.

```sh
node examples/samples.js codex | node bin/turnbloat.js --strict -
node bin/turnbloat.js --sample both --json
```

The generated Codex fixture contains six primary markers. Five fall in the cluster spanning lines 23–67. Lines 17 and 85 are large tool result rows. Compare with the generated Claude Code input to exercise the two-file view. Its different content makes this an interface example only.

打开页面后，在“重复媒体”发现中跳转到首次行与重复行。详情统计额外负载，上方柱图显示整行或整段字节。Codex 样例共有六个主标记，其中五个落在第 23–67 行的密集组内。第 17 和 85 行属于大型工具返回。命令行支持管道输入，单个 `-` 只能出现一次。

## Bring a file · 选择实际文件

Use an **authorized, complete UTF-8 JSONL** transcript. Each nonblank line should hold one object. Raw arrays, rendered Markdown conversations and generic provider HTTP logs are outside the supported formats. A minimal pair of Codex records looks like this.

```jsonl
{"type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_image","image_url":"data:image/png;base64,YWJj"}]}}
{"type":"compacted","payload":{"replacement_history":[{"type":"message","content":[{"type":"input_image","image_url":"data:image/png;base64,YWJj"}]}]}}
```

This tiny synthetic payload illustrates accounting. The parser finds 8 Base64 bytes and 4 repeated bytes without decoding or displaying an image. Select one session at a time or two separate files to compare. Concatenating unrelated sessions can join unrelated clusters and repeat histories. Use `--` before paths beginning with a dash.

请只处理有权使用的 UTF-8 JSONL，一行一个事件对象。上面的占位负载只用于测试计数，共 8 字节 Base64 文本，额外副本 4 字节。程序不解码或展示图片。请选择独立会话文件，避免直接把不同会话拼成一份。若浏览器限制本地 Web Crypto，请在支持该接口的现代浏览器中打开，或使用 Node.js 命令行。

## Accounting rules · 统计口径

For names beginning with a dash, include the directory prefix or quote the name in PowerShell, for example `node bin/turnbloat.js -- '-dash.jsonl'`. Unsupported attachment types trigger a coverage warning. Recognized inline image blocks and image-file attachments count their physical Base64 payloads. Codex local image paths count as external references and are never opened.

PowerShell 中若文件名以短横线开头，请写成 `./-dash.jsonl` 或在 `--` 后用单引号包住文件名。支持的内嵌图片与文件型图片附件会按实际 Base64 负载计量，未知附件类型会提示覆盖不足。Codex 本地图片路径只计入外部引用。

| Signal | Rule |
| --- | --- |
| File and row bytes | Include the byte-order mark and line delimiters. LF, CRLF, CR and the final unterminated row are supported. Blank, damaged and skipped lines still contribute to file size. |
| Media | Count recognized inline Base64 text after removing headers and whitespace. Repeated identical payloads count only their additional copies. External URLs, local files and blob pointers are never opened. |
| Tool results | Count the full physical row once even when it contains several results. A row is large at 65,536 bytes. Media can occur inside the same row. |
| Repeated calls | Compare format, tool class, namespace, name and comparable input. Object keys are ordered, array positions preserved and custom text compared literally. Snapshot history does not represent fresh calls. |
| Compaction | Track primary markers separately from notices or summaries. Adjacent same-format markers join a cluster when separated by at most 20 lines **or** 120 seconds on ordered timestamps. A cluster requires two markers. Its byte total sums only the marker rows. |

The analyzer recognizes selected Codex `response_item`, `event_msg`, `compacted`, history and metadata shapes. Claude Code paths include user, assistant, tool result, attachment and supported system records. A warning can mean a partially readable record. Repeated calls can be deliberate polling or retries. A nearby marker does not establish why a compaction took place.

文件与整行统计包含换行符。重复媒体统计去掉头部与空白后的 Base64 文本。工具结果以物理行为单位，同一行的多个返回只计一行。两类可能重叠，请勿相加。相同工具与规范化参数可能代表主动轮询或重试。主压缩标记与通知分开计数。同格式相邻标记行号差不超过 20 行，或有效时间差不超过 120 秒，就会归为连续组。至少两个标记成组，组内体积只合计标记行。

## Set a budget · 预算配置

Start with [budget.json](../examples/budget.json) for one input or [regression.json](../examples/regression.json) for two. Supply a regular UTF-8 JSON file of at most 32 KiB. Only version 1, recognized metrics and integer limits are accepted. Limits are inclusive. Duplicated keys and empty rules fail validation.

```json
{
  "version": 1,
  "max": { "repeatedCalls": 3 },
  "growth": { "repeatedMediaBytes": 0, "toolOutputBytes": 16384 }
}
```

`max` checks the final input, A by itself or B in a pair. Values must be nonnegative. `growth` requires two inputs and checks signed **B − A**. A negative maximum growth requires a decrease. These examples produce one deliberately failing check and one passing check.

```sh
node bin/turnbloat.js --budget examples/budget.json --sample codex
node bin/turnbloat.js --budget examples/regression.json --sample both --json
```

The first exits 1. Its 376,068 repeated bytes exceed 262,144. The second exits 0 and reports a change of −376,068 repeated media bytes. For a useful performance comparison, repeat the same task and change just one workflow setting.

Supported metrics are `bytes`, `lines`, `compactions`, `compactClusters`, `compactionBytes`, `compactionRepeatedMediaBytes`, `toolCalls`, `repeatedCalls`, `toolOutputs`, `largeToolOutputs`, `toolOutputBytes`, `mediaCount`, `mediaBytes`, `repeatedMediaCount` and `repeatedMediaBytes`.

| Exit | Meaning |
| --- | --- |
| 0 | Recognized data. When a budget is set, coverage was complete under these checks and the limits passed. |
| 1 | No recognized rows, a strict coverage warning, or a budget reporting `exceeded` or `incomplete`. |
| 2 | Usage, configuration or read error. |

`--json` with one input returns the report directly. With two inputs it returns `{version, a, b, delta}`. Budget mode adds `budget.status` and `budget.checks`. It implies `--strict` for every input. A warning takes precedence over a threshold breach in the status. Individual checks retain their measured values. A run without warnings covers only recognized rules.

`max` 对最后一份输入生效，双文件时只看 B。`growth` 要求两份输入，按 B 减 A 计算，负上限要求实际下降。等于上限视为通过。预算自动启用严格模式，两份输入中任何一份有覆盖警告都将标为 `incomplete`。上文第一条命令预期退出 1，第二条退出 0。用真实文件比较工作流时，应尽量控制任务和输入一致。

## Large inputs and privacy · 大文件与隐私

- The scanner processes bytes in 64 KiB slices. Rows beyond 8 MiB use string projection to preserve supported media measurements and structure while reducing retained content. These rows are flagged `projected`. The 8 MiB figure is a structure budget, not an absolute file limit.
- Excessive structure, nesting beyond 64 levels, more than 100,000 structure items or 4,096 projected strings can cause a row to be skipped. Unsupported blocks, invalid UTF-8, malformed JSON, duplicate keys and incomplete arguments trigger coverage diagnostics. Counts outside the affected content remain available.
- Recent history retains up to 4,096 distinct media keys and 4,096 call keys. Older matches can be missed after eviction. The timeline aggregates to at most 128 contiguous buckets. Up to 128 priority findings are retained. Check `totalFindings` and `warnings` before interpreting the visible list.
- The [JavaScript API](../lib/analyzer.js) accepts an iterable or async iterable of `Uint8Array` chunks. Use `analyze(source, { signal, onProgress })` and `compare(a, b)`. The browser requires Web Crypto. Offline analysis still uses process memory and the browser’s file picker.
- 程序按 64 KiB 分块，大于 8 MiB 的单行会尝试保留结构和媒体计量，并提示精简解析。过深或过于复杂的结构可能只保留行号和字节。重复历史每类最多 4,096 个键，图表最多 128 段，优先发现最多 128 项。解读时请检查全部计数和覆盖警告。

See the [Codex rollout examples](https://github.com/openai/codex/blob/main/codex-rs/rollout/src/recorder_tests.rs), [Codex item definitions](https://github.com/openai/codex/blob/main/codex-rs/protocol/src/items.rs), [Claude Code session guide](https://code.claude.com/docs/en/how-claude-code-works) and [Anthropic tool message formats](https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls). These upstream formats can evolve.
