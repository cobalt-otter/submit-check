# Architecture / 架构

The source entry point is `index.html`. Classic scripts and CSS are loaded from the same checkout, so opening a local file does not require module fetching, a service worker or a server. The distribution builder inlines the necessary resources into a single HTML file. Node and Python are development tools only.

| Component | Responsibility |
| --- | --- |
| `zip.js` | Read bounded ranges of a Blob, decode classic ZIP records and validate paths, limits and local/central header agreement. Skip compressed member bytes. |
| `files.js` | Convert a browser-selected folder’s visible FileList to root-relative metadata. Bound iteration and validate paths without reading bodies. |
| `rules.js`, `schemas/`, `presets/` | Validate old and new rules, evaluate metadata, and produce localized rows with stable check codes. |
| `receipt.js` | Build a portable description of a finished validation and render human-readable text. |
| `app.js` and local UI resources | Manage file selection, language, editing, progress and cancellation. Invalidate the old outcome immediately when inputs change. |
| `scripts/build.py` | Assemble and verify the checked-in standalone page and consumer ZIP. |
| `tests/` | Exercise metadata boundaries and reporting in Node and exercise actual file selection in browsers. |

选择文件后，读取器只向规则引擎提供条目名称、目录标记和已知大小。网页通过 DOM 文本节点呈现路径与提示。回执由用户主动下载，包含运行时可见的规则和检查结果；分享回执也会分享其中列出的文件名。

A ZIP reports compressed and declared uncompressed sizes. The selected ZIP’s physical byte length is available separately. A browser folder exposes the size reported by each File, but has no final ZIP byte length. Unknown information must remain unchecked. In both modes the browser application has no reason to read actual PDF, text or other submission payloads.

## Maintenance boundaries

Keep the receipt and validation logic independent of browser UI state. Use a generation identifier or abort signal so a slower prior run cannot replace a newer result. Evaluate resource ceilings before expensive iteration. Treat names as untrusted text. Keep original names byte-for-byte where valid and reject ambiguous names at the input boundary.

The distribution and release checks may inspect generated, project-owned samples while building and testing. The consumer application never extracts user archive members.
