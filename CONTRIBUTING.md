# Contributing to Turnbloat

Start from a short, reproducible case. State the expected observation, the observed result and the environment. Keep local paths and personal or organizational data out of reports. For sensitive findings, read [SECURITY.md](SECURITY.md).

## Local checks

Use a full Git clone and Node.js 22 or newer. Run these commands from the project root. The core suite needs no separate test framework. Check the test count before treating a successful exit as evidence.

```sh
npm test
npm pack --dry-run --ignore-scripts
```

Use generated transcripts only. For parser changes, exercise split UTF-8, malformed input and oversized lines. Run `npm run test:large` and compare the report with independent byte counts.

## Browser tests

The optional tools are isolated in [e2e](e2e/package.json). The following setup downloads development tools and browsers. The application itself runs locally. On Linux the browser binaries also need their system libraries.

```sh
npm ci --prefix e2e --ignore-scripts
node e2e/node_modules/playwright/cli.js install chromium firefox webkit
node e2e/run.mjs chromium firefox webkit
```

Use `node e2e/run.mjs` for Chromium alone. If Chrome and Edge are already installed, pass `chrome msedge` as additional targets. The harness opens a fresh offline context, exercises real interactions, checks downloaded data and runs axe on selected screens. Automated checks cover only part of accessibility. Verify keyboard navigation, focus, narrow layouts and both languages manually.

## Pull requests

- Keep each change reviewable and include a regression test.
- Explain what changes for a user, including exit codes, report fields and limits.
- Preserve the offline workflow. Justify new dependencies and record their licenses.
- Update the English and Chinese guides together. Capture screenshots with generated inputs only.
- Contributions are accepted under the [MIT license](LICENSE).

## 中文贡献说明

请用最小合成输入复现问题，写明环境、预期、实际结果及复测命令。请勿附上生产日志、真实会话或私有仓库。在完整 Git 克隆根目录运行 `npm test` 并核对实际测试数。页面改动还需按上文安装隔离的测试依赖，验证键盘、窄屏和中英文交互。修改输出格式、退出码或处理范围时，请同步更新测试和两份 README。
