# SubmitCheck

**提交前，在自己的浏览器里核对 ZIP 或文件夹。** 教师或队长可以编写规则，提交者可以按提示修正缺件、目录层级、命名和大小问题，并下载检查回执。所有检查均在本机完成。

**Check a submission before handing it in.** Write or import a reusable rule, choose a ZIP or folder, and download a record of the checks and suggested fixes. The app processes files in your browser.

## 下载与启动 / Download and open

- **只需应用 / App only:** [SubmitCheck.html](dist/SubmitCheck.html). 在 GitHub 文件页面选择 **Download raw file**，下载到本机后用桌面浏览器打开。Download the raw file and open it in your browser. This single file contains the interface, styles, rules and reader.
- **带样例 / With demos:** [SubmitCheck-v1.1.0.zip](dist/SubmitCheck-v1.1.0.zip). 解开这个发行包，然后打开其中的 HTML。Unpack the distribution and open its HTML file. The original samples, instructions and license travel with it.
- **源码 / Source checkout:** 直接打开 [index.html](index.html)，保留同目录的脚本与样式。On macOS, run `open index.html`. Anyone serving a checkout from a static web server can use the same page. Using the browser app is completely offline.

### 开始自检 / First check

1. 选择界面语言。打开规则编辑器，应用预设或导入教师提供的 JSON。Choose a language, then apply a preset or import the organizer’s rule. Organizers can edit the form or JSON and export the finished rule.
2. 选择或拖入 ZIP，或使用支持目录选择的浏览器选择文件夹。Use Tab and Enter for the pickers. With default macOS WebKit keyboard navigation, use Option-Tab to move between interactive controls. An imported rule and an archive can be selected in either order.
3. 逐条阅读失败项和修复建议。可返回修改原文件，再重新选择。Read the findings, fix the original submission and select it again. Slow scans provide progress and a cancel control.
4. 下载人类可读文本或 JSON 回执。Receipts contain applied rules and findings, including any filenames mentioned in them. Review that metadata before sharing. A receipt is a dated snapshot of the checks. It carries no digital signature or file fingerprint.

从源码开始，可先选 [旧版模板](rules-template.json) 和 [正常样例](examples/normal.zip)，再换成[缺少声明的样例](examples/missing-declaration.zip)。后者应指出缺少 `declaration.pdf`。The valid sample satisfies the metadata rules; its contents still appear as unchecked.

## Rules and checks / 规则

Rule schema version numbers are independent of application versions. SubmitCheck v0.1 wrote version **1** JSON. SubmitCheck v1.0 also accepts version **2**. Both formats are validated on import. [Schemas](schemas/) · [Presets](presets/)

| 设置 / Setting | Meaning |
| --- | --- |
| v1 `requiredFiles` | Exact, case-sensitive file paths. `rules-template.json` preserves the original 10 MiB per-file and 20 MiB ZIP template. |
| v2 `requiredPatterns`, `optionalPatterns`, `forbiddenPatterns` | Match names relative to the selected root or single wrapper. Required patterns need a match, optional patterns describe optional items, forbidden matches fail. Ordinary extra files still face the common type, path and size rules. |
| `allowedExtensions` | Allowed final filename suffixes, compared case-insensitively. An extension says nothing about the file’s true type. |
| `maxFileBytes`, `maxZipBytes` | Upper limits in bytes, inclusive. ZIP mode compares declared member sizes and the selected archive’s measured file length. |
| v2 `maxTotalBytes`, `maxFiles`, `maxDepth` | Bound aggregate member size, number of files and component depth under the applicable root. |
| `topLevel` | `root` requires files directly at the root. `single-folder` requires one wrapping directory and evaluates required paths within it. `any` permits directories and uses exact archive-relative paths. |

In v2 patterns, `*` matches within one path component, `?` matches a single character, and a whole `**` component can match zero or more directory components. Use forward slashes for relative paths. Path matching is case-sensitive. Files differing only by case or equivalent Unicode spellings can collide on another system and are rejected. The editor checks literal path components against the same portable naming rules as ZIP and folder input. For example, use `CON1.pdf` in place of the reserved Windows name `CON.pdf`. Windows 保留名称也适用于规则中的目录和文件名。

## ZIP, 文件夹与回执 / What is verified

| Input | Known | Remains unchecked |
| --- | --- | --- |
| ZIP | Actual byte length of the selected ZIP, names, structure and metadata consistency, declared compressed and uncompressed member sizes. | File bodies, true file types, CRC calculated from contents, actual bytes after decompression. |
| Folder | Browser-provided relative paths and file sizes for the selected visible files. The selected folder itself acts as the root. | Future ZIP size, compressed sizes, empty directories and anything the browser did not enumerate. |
| Unsupported or invalid input | A specific error, with no current passing result. Changing a selection or rule invalidates the earlier receipt. | No conclusion about the submission’s contents. |

大小计算不能验证文档正文或实际解压大小。网页不解压、不执行、不改名、不上传，也不向磁盘写入成员。文件夹模式不会把材料自动制作成 ZIP。分发包中的演示材料全部合成，可安全地重新生成。

The metadata reader supports classic, single-volume ZIP, stored and Deflate, standard 32-bit data descriptors, ASCII or explicitly UTF-8-tagged names, and recognized timestamp/Unix-owner extras. It rejects ZIP64, encryption, multi-volume archives, self-extracting prefixes, trailing padding, archive-wide comments, unsupported compression and unknown supplemental fields. It rejects ambiguous paths, special links, duplicate or inconsistent records, and corrupt headers. A corrupt compressed payload may be undetectable when the metadata is internally consistent.

中文文件名需要明确的 UTF-8 标记。有些 macOS 压缩工具会省略该标记，浏览器便无法确认编码，应用会报告错误。可先使用文件夹模式。如果要检查最终 ZIP，可在材料所在目录运行以下命令，替换成实际文件名，再选取生成的 ZIP。

```sh
python3 -m zipfile -c submission.zip report.pdf declaration.pdf 附注.txt
```

macOS ZIPs may include a separate `__MACOSX/` tree or `._*` metadata files. Those entries participate in the same layout, suffix and count checks as other entries.

**ZIP reader ceilings:** 128 MiB archive, 1,000 entries including directory entries, 4 MiB central directory, 1,024-byte member names, 64 path components and 4,096 bytes of extras per header. User rules cannot increase these ceilings. Folder mode accepts at most 1,000 visible files. Each relative path is limited to 1,024 UTF-8 bytes and 64 components; the selected root name is checked separately. Rule files are limited to 64 KiB. Each v2 list allows 64 patterns of up to 256 Unicode code points. Wildcard evaluation stops at two million matching steps and reports a resource-limit failure.

## Compatibility / 环境边界

Desktop release targets are Chromium, Firefox and WebKit. The verification matrix pairs Ubuntu 24.04 with Chromium, Windows Server 2025 with Firefox, and macOS 15 with WebKit, using Playwright 1.65.2 and its pinned revisions: Chromium 159.0.8154.6, Firefox 159.0 and WebKit 27.2. Mac Edge 158 is also exercised directly. Playwright WebKit is a browser engine build; a Safari desktop or iPhone test must be run separately. Firefox on the development Mac (macOS 27.2.1) could not open its automation profile, so its release check runs on Windows. Older browser versions, older OS releases and platform/engine pairings outside this matrix have no compatibility guarantee. The release’s tested OS baseline is Ubuntu 24.04, Windows Server 2025 and macOS 15 for those pairings. The source and bundled page require JavaScript, File/Blob, TextDecoder, AbortController and current DOM download APIs.

目录选择取决于浏览器是否提供带相对路径的目录选择器。没有此能力时请改选 ZIP。Folder picking and opening local HTML on a phone depend on the browser, OS and file manager. A file manager preview may show the document without running it. Use a browser or a static web copy when that happens. The mobile-viewport checks cover layout and input controls. They do not certify physical-device file managers, assistive technology or embedded webviews.

## Development / 维护

运行页面不需要开发工具。The test/build environment pins Node.js **26.14.0** and the browser test dependencies in the lockfile. Use Python **3.9 or newer** for the builder and generators; verification covers Python 3.9.6 on the Mac and 3.12 in CI.

```sh
python3 examples/generate.py --check
npm test
python3 scripts/build.py
python3 scripts/build.py --check
python3 -B tests/build.test.py
npm ci --ignore-scripts --no-audit --no-fund --cache .npm-cache
npm audit --audit-level=moderate --cache .npm-cache
npm run browser:install -- chromium firefox webkit
npm run test:browser
node scripts/benchmark.cjs
python3 scripts/check-release.py
```

On Windows use `python` if that is the registered Python launcher. Browser installation is for development and CI. The standalone app requires none of these commands. For a static server on your own machine, run `python3 -m http.server 8000 --bind 127.0.0.1` in the project directory and open `http://127.0.0.1:8000/index.html`.

[Architecture](docs/ARCHITECTURE.md) · [Benchmark and methodology](docs/BENCHMARK.md) · [Release checklist](DEVELOPMENT-V1.md) · [Contributing](CONTRIBUTING.md) · [Changelog](CHANGELOG.md) · [Release notes](docs/RELEASE-1.0.0.md) · [CI](.github/workflows/ci.yml)

## License / 第三方说明

Original application code, tests, rules and synthetic examples are [MITNC-1.0](LICENSE). The distributed page bundles no third-party runtime packages, fonts or commercial assets. Original synthetic PDF examples reference a standard font name without embedding font software. Playwright is a development-only dependency from Microsoft, licensed under Apache-2.0. Python, Node, browsers and CI actions are external tools distributed under their respective licenses.

本分支中本项目有权授权的原创材料使用 [MITNC-1.0](LICENSE)。已发布的旧版、第三方组件和单独标注许可的快照，均保留各自的原许可。

### Receipt backup and calendar reminders (Round 3)

Choose a local deadline and download an `.ics` reminder (15-minute event, one-hour alarm, RFC 5545 text escaping and UTF-8-safe 75-octet folding). The in-memory receipt backup panel keeps up to 32 deduplicated receipts (no localStorage, never uploaded) and supports strict validated backup JSON export/import (512 KiB UTF-8 ceiling, dangerous-key/depth/surrogate checks, atomic idempotent merge). Backups and list labels may contain filenames from receipts.

选择本地截止时间可下载 `.ics` 日历提醒（RFC 5545 转义与 75 字节安全折行）；“回执备份”面板仅在页面内存中保存最多 32 份去重回执，支持严格校验后的 JSON 备份导出与幂等合并导入（拒绝 `__proto__` 等键），不会上传到网络。
