![Turnbloat 项目封面](docs/assets/cover.png)

# Turnbloat

[English](README.md) · [统计口径与教程](docs/guide.md) · [预算配置示例](examples/budget.json) · [MIT](LICENSE)

**会话文件突然多出来的几 MB，究竟写在哪几行？** 聊天界面里只出现一次的截图，可能在保存的历史里反复出现。某一次工具返回也可能占掉大部分空间。Turnbloat 把文件体积对应到具体行号，帮助你判断下一步该查哪里。

在本机分块读取 **Codex rollout** 和 **Claude Code JSONL**。不用上传日志、打开外置附件或逐段翻阅对话。调整工作流之后，可以对比两份文件，或在命令行检查增长上限。

## 直接打开页面

下载或克隆完整目录，在本地打开 [index.html](index.html)，保留同级文件夹。无需安装依赖、启动服务器或配置 API Key。

1. 从内置 Codex 示例的第 9 行跳到第 59 行。这一份重复内容额外占用 42,728 字节 Base64 负载。
2. 点击尖峰、输入行号或筛选发现。使用对数刻度查看大记录旁边的小记录。
3. 点击“对比”，选择“使用 Claude Code 示例”。两幅图共享字节刻度，行号各自独立，表中差值按 **B − A** 计算。
4. 选择“打开 JSONL”替换示例，一次可选一到两份文件。“导出 JSON”保存统计与位置，省略会话正文。

![两份合成记录的真实对比界面，标出重复媒体、工具返回和压缩位置](docs/assets/workspace-zh.png)

## 命令行运行

在项目根目录使用 Node.js 22+，运行时无需安装 npm 依赖。

```sh
npm start
node bin/turnbloat.js --sample codex --json
node bin/turnbloat.js --sample both --budget examples/regression.json
```

分析自己的记录时，替换下面的文件路径。

```sh
node bin/turnbloat.js --strict session.jsonl
node bin/turnbloat.js --json before.jsonl after.jsonl
node bin/turnbloat.js --budget examples/budget.json session.jsonl
```

[预算示例](examples/budget.json) 限制重复媒体字节、压缩密集组数和大型结果行数。[回归配置](examples/regression.json) 还会检查 B 相对 A 的增长。预算模式自动启用严格覆盖检查。存在覆盖警告时无法判为通过。退出码和自动化用法见[教程](docs/guide.md)。

## 如何读数

| 发现 | 计量方式 |
| --- | --- |
| 重复媒体 | 已识别的内嵌 Base64 负载首次出现后，多出的副本字节 |
| 大型工具结果 | 含换行符在内达到 65,536 字节的物理结果行 |
| 压缩密集组 | 至少两个相邻的主压缩标记，展示起止行和标记行的字节数 |
| 重复调用 | 保留窗口内工具身份相同、可比较参数一致的记录 |

内置 Codex 样例共 112 行、1,130,611 字节。内嵌媒体共 478,648 字节，其中额外副本占 376,068 字节。这些数值可用[合成数据生成器](examples/samples.js)复算。两份示例的内容与结构不同，不能用来比较厂商性能。

**边界**　不同类别可能重叠，文件字节不能用于换算 token 或账单，也无法证明工具实际执行次数或压缩原因。程序对历史、发现和图表分段设置上限。遇到未知结构、大行精简解析或外置附件时，请先看覆盖提示。

**隐私**　工具不会自动查找会话目录。报告省略提示词、工具名、文件名、参数、绝对时间和内容摘要值。统计与相对时间仍可能暴露使用模式，分享前请按[安全说明](SECURITY.md)核对。

[测试与贡献](CONTRIBUTING.md) · [第三方声明](THIRD_PARTY.md) · [版本记录](CHANGELOG.md)
