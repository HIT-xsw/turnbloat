![Turnbloat. Find the lines behind a growing session.](docs/assets/cover.png)

# Turnbloat

[简体中文](README.zh-CN.md) · [Measurement guide](docs/guide.md) · [Budget example](examples/budget.json) · [MIT](LICENSE)

**Where did the extra megabytes in your agent session come from?** A screenshot can appear once in a conversation and many more times in the saved history. One large tool result can also dominate a transcript. Turnbloat maps the bytes back to the lines that hold them.

Inspect a local **Codex rollout** or **Claude Code transcript** without uploading it, opening referenced media or reading through the conversation. Compare two files after changing a workflow and use the CLI to check a size budget.

## Start in the browser

Open [index.html](index.html) from the downloaded or cloned directory. Keep the other folders next to it. No server, API key or package installation is needed.

1. Follow **First L9 → Repeat L59** in the generated Codex example. That copy adds 42,728 bytes of Base64 payload.
2. Click a spike, jump to a line or filter the findings. Switch to a log scale to see small records next to a large one.
3. Select **Compare → Use Claude Code example**. The two traces share a byte scale and have independent line axes. The table reports **B − A**.
4. Choose **Open JSONL** to replace the examples with one or two files. **Export JSON** writes counts and positions without transcript content.

![Actual two-file comparison showing repeated media, a tool result and compaction markers](docs/assets/workspace.png)

## Start in a terminal

Use Node.js 22+ from the repository root. There are no runtime npm dependencies.

```sh
npm start
node bin/turnbloat.js --sample codex --json
node bin/turnbloat.js --sample both --budget examples/regression.json
```

To analyze files you explicitly select, replace the example paths.

```sh
node bin/turnbloat.js --strict session.jsonl
node bin/turnbloat.js --json before.jsonl after.jsonl
node bin/turnbloat.js --budget examples/budget.json session.jsonl
```

The [budget](examples/budget.json) limits extra media bytes, compaction clusters and large result rows. [Regression rules](examples/regression.json) can also cap growth from A to B. A budget implies strict coverage. Unreadable records or coverage warnings can prevent a pass. See [the tutorial](docs/guide.md) for exit codes and automation.

## What the numbers mean

| Finding | Measurement |
| --- | --- |
| Repeated media | Extra copies of recognized inline Base64 payloads after their first appearance |
| Large tool result | A physical result row of at least 65,536 bytes, including its delimiter |
| Compaction cluster | Two or more nearby primary compaction markers, with line ranges and bytes in those marker rows |
| Repeated call | A matching tool identity and comparable arguments in the retained history |

The built-in Codex fixture has 112 lines and 1,130,611 bytes. Of its 478,648 inline media bytes, 376,068 are additional copies. These are reproducible measurements of [synthetic data](examples/samples.js). The two fixtures exercise different formats and support no claim about relative vendor performance.

**Limits.** Categories can overlap. File bytes cannot establish token usage, cost, actual tool execution or the cause of a compaction. The parser uses bounded histories, a compact timeline and warnings when coverage is partial. Unknown formats, projected records and external attachments deserve review.

**Privacy.** The tool never searches for session directories. Reports omit prompts, names, arguments, complete timestamps and content hashes. Measurements and relative times may still reveal patterns. Review [security notes](SECURITY.md) before sharing.

[Tests and contributions](CONTRIBUTING.md) · [Third-party software](THIRD_PARTY.md) · [Changelog](CHANGELOG.md)
