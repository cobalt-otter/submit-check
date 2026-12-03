# SubmitCheck

提交前，在浏览器本地核对 ZIP 的文件清单和教师或队长给出的规则。页面可从磁盘直接打开，无需安装、账号或服务端。报告分别标示「通过」「失败」「未检查」，并给出修复方法。

## 开始使用

1. 保留项目文件的相对位置，用桌面浏览器打开 [index.html](index.html)。macOS 可在项目目录运行 `open index.html`。
2. 教师或队长点击「下载规则模板」，可用任意文本编辑器修改 JSON，然后把规则发给提交者。仓库也提供同一份 [rules-template.json](rules-template.json)。
3. 提交者分别选择或拖入规则与 ZIP。两个文件都就绪时自动检查，也可以用 Tab 定位、Enter 打开选择器。
4. 在「检查结果」逐项查看失败原因。修改原文件、重新打包，再选择新 ZIP。「清空选择」可开始下一次检查。

用模板分别试 [normal.zip](examples/normal.zip) 和 [missing-declaration.zip](examples/missing-declaration.zip)。前者通过已检查的规则，文件内容一项显示「未检查」。后者会指出缺少 `declaration.pdf`，并提示核对其完整路径和大小写。

## 规则 v1

| 字段 | 模板值 | 行为 |
| --- | --- | --- |
| `version` | `1` | 使用此版本的字段定义，陌生字段会被拒绝。 |
| `requiredFiles` | `["report.pdf", "declaration.pdf"]` | 逐项精确匹配相对路径，区分大小写，可为空数组。最多 256 项。 |
| `allowedExtensions` | `[".pdf", ".txt"]` | 取文件名的最后一个后缀，忽略大小写。允许 1–64 项，每项含前导点、最多 32 个 Unicode 码点。 |
| `maxFileBytes` | `10485760`（10 MiB） | 比较 ZIP 为每个文件声明的未压缩字节数。 |
| `maxZipBytes` | `20971520`（20 MiB） | 比较所选 ZIP 本身的实际字节数，包括头、目录和压缩数据。 |
| `topLevel` | `"root"` | 见下表。 |

| 目录策略 | 所需路径为 `report.pdf` 时 |
| --- | --- |
| `root` | 文件必须直接位于 ZIP 根目录，任何子目录都会触发目录检查失败。 |
| `single-folder` | 根目录只能有一个包装目录。若目录名为 `team/`，则匹配 `team/report.pdf`。允许该目录包含子目录。 |
| `any` | 允许目录存在，仍从 ZIP 根目录精确匹配。要匹配 `team/report.pdf`，请把完整相对路径写进规则。 |

大小上限为大于零的整数字节数，恰好等于上限时合规。规则接受不超过 64 KiB 的 UTF-8 JSON。超出规则的整体 ZIP 大小上限时，直接报告大小失败，其余成员项目标为未检查。超出读取器硬上限时结束检查并显示错误。

## 能检查什么

应用读取 ZIP 结束记录、中央目录、本地文件头及支持的数据描述符，核对结构和声明。每个成员的数据区均被跳过。所选文件留在当前页面内存中，程序没有上传、执行成员、解压或重命名的功能。

即使元数据检查通过，正文可能损坏，声明的实际大小也可能不实。工具不验证 PDF 正文、真实类型、CRC、压缩数据的完整性或实际解压字节数。需要这些结论时，请用可信的文件查看器或归档工具另行核对。

支持经典单卷 ZIP 的存储和 Deflate 压缩方式。读取器接受明确的 UTF-8 名称和未标记的 ASCII 名称，拒绝无法确认编码、存在路径冲突、结构不一致或使用不支持特性的归档。符号链接、其他特殊条目及未知的扩展字段也会被拒绝。常见时间戳和 Unix 所有者扩展字段受支持。ZIP64、加密、分卷、自解压前缀和整包注释均超出 v0.1 支持范围。目录、成员数量及头部有独立硬上限，即使自定义规则给出的值更大也会生效。

| 硬上限 | 数值 |
| --- | --- |
| ZIP 文件 | 128 MiB |
| 文件与目录条目合计 | 1,000 |
| 中央目录 | 4 MiB |
| 单个条目名称 | 1,024 字节 |
| 单个头的扩展字段区域 | 4,096 字节 |
| 路径层数 | 64 |

## 合成样例

| 选择 | 默认规则下的预期 |
| --- | --- |
| `examples/normal.zip` | 已检查项通过，内容仍为未检查。 |
| `examples/missing-declaration.zip` | 缺少必需的 `declaration.pdf`。 |
| `examples/wrapped.zip` | 压缩包多套一层 `submission/`。 |
| `examples/multiple-folders.zip` | 两份 PDF 位于不同子目录，违反 `root`。 |
| `examples/over-limit.zip` | `oversized.txt` 的声明大小比 10 MiB 上限多一个字节。 |
| `examples/malformed.zip` | ZIP 结束记录截断，显示错误。 |
| `examples/normal.zip` 搭配 `examples/tight-zip-limit.json` | ZIP 字节数超过自定义规则的 256 字节上限。 |

可运行 `python3 examples/generate.py` 重建样例，`--check` 比较生成结果与仓库中的文件。

## 开发与验收

网页使用原生 HTML、CSS 和经典 JavaScript，没有运行时依赖。开发验证使用 Node.js **26.14.0**、Python 3 标准库以及本地 Chrome、Chromium 或 Edge。在项目根目录运行以下命令。

```sh
python3 examples/generate.py --check
node --test tests/*.test.cjs
node tests/browser.mjs
```

浏览器测试直接从磁盘打开网页，下载实际模板，选择及拖放样例，在 390 像素宽视口检查布局，并监听文件选择后的页面网络请求及被内容安全策略阻止的网络尝试。测试启动带独立临时配置的无头浏览器，结束后会清理。若浏览器位于自定义位置，可设置 `BROWSER_PATH` 为可执行文件路径。[CI](.github/workflows/ci.yml) 在推送与拉取请求时运行这些命令。

## 许可与第三方说明

应用代码、合成样例与测试按 [MIT 许可证](LICENSE) 发布。网页没有随附第三方库、字体文件或商业素材。示例 PDF 引用标准字体名称，不包含字体程序。开发验证使用系统提供的 Node.js、Python、浏览器与 GitHub Actions，相关软件按各自许可证分发。
