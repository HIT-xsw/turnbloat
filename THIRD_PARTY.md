# Third-party software and attribution

Turnbloat is licensed under [MIT](LICENSE). The application has **zero runtime npm dependencies**. The shipped source, sample generators, diagrams and icons are original to this project. Screenshots show this application running its own generated examples. No third-party font, browser binary, production trace, model or SDK is bundled.

## External runtime

- [Node.js](https://github.com/nodejs/node/blob/main/LICENSE) provides the command-line runtime and built-in libraries. Its distribution contains the MIT license and additional component notices.
- The local page uses browser APIs and installed system fonts. The vendor and product names identify the input formats. This project is independent of their vendors.

## Optional test tools

Versions and integrity hashes are recorded in [the browser test lockfile](e2e/package-lock.json). These tools are fetched only for development or CI. Their own notices and license terms apply when installed or redistributed.

| Component | Version | License | Role |
| --- | --- | --- | --- |
| [Playwright](https://github.com/microsoft/playwright/blob/v1.66.1/LICENSE) and playwright-core | 1.66.1 | Apache-2.0 | Browser automation by Microsoft and contributors |
| [axe-core](https://github.com/dequelabs/axe-core/blob/v4.14.1/LICENSE) | 4.14.1 | MPL-2.0 | Accessibility checks by Deque Systems and contributors |
| [actions/checkout](https://github.com/actions/checkout/blob/3d3c42e5aac5ba805825da76410c181273ba90b1/LICENSE) | v7.0.1 | MIT | CI checkout by GitHub, Inc. and contributors |
| [actions/setup-node](https://github.com/actions/setup-node/blob/8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce/LICENSE) | v7.2.0 | MIT | CI runtime setup by GitHub, Inc. and contributors |

Playwright browser downloads and any locally installed browsers are separate distributions subject to their own terms. No development package is included in the CLI package.

## 中文摘要

运行时没有 npm 第三方依赖。Node.js 由使用者自行安装。测试工具版本、用途及许可如上。浏览器、字体、上游实现与私有样本均未随仓库分发。示例和图形由本项目生成，涉及外部格式的资料链接见 [使用指南](docs/guide.md)。
