# SubmitCheck v1.0 benchmarks

## ZIP metadata and rule evaluation

Run the benchmark from the project root with Node.js 26.14.0.

```sh
node scripts/benchmark.cjs
```

| Case | Entries | ZIP bytes | Requests to the file API | Requested bytes | Largest request | Median |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Fresh Node process and metadata modules | | | | | | 25.67 ms |
| Classroom demo | 3 | 1,548 | 8 | 318 | 172 | 0.06 ms |
| 1,000 stored files of 32 KiB each | 1,000 | 32,870,022 | 2,002 | 102,022 | 59,000 | 38.07 ms |

Measured on an Apple M5 (arm64) with macOS 27.2.1, Darwin 27.2.0 and Node.js v26.14.0.

The startup median uses 11 fresh Node processes that load the ZIP and rules modules and exit. The timing includes process startup and shutdown. The OS filesystem cache stays in its normal state. For each archive, the benchmark warms up once and reports the median of 11 timed metadata parses and rule evaluations. It loads or constructs each synthetic input before timing starts.

The benchmark records the byte ranges requested by the ZIP reader against a memory-backed file interface. It checks each range against the archive's member payload boundaries and fails on any overlap. The large input reaches the ZIP reader's 1,000-entry ceiling. Each large run requested about 0.31% of the ZIP's bytes. These measurements cover the parser and rule evaluator. Browser startup, rendering, file-picker time, physical disk I/O, OS cold-cache performance and peak memory are outside this measurement.

## Offline page startup

With the project's Playwright development dependency installed, build the page and run the startup benchmark from the project root. On macOS with Microsoft Edge installed:

```sh
python3 scripts/build.py
SUBMITCHECK_CHROMIUM_CHANNEL=msedge node scripts/benchmark-page.mjs
```

Omit the channel variable to use Playwright's installed Chromium. The benchmark starts five fresh headless processes, each with an isolated offline browser context, and navigates by `file://` to `dist/SubmitCheck.html`. Each run checks that the page initializes a version 2 rules editor, produces no page errors, and requests no separate files or network resources during startup.

| Phase | Median |
| --- | ---: |
| Browser launch through editor readiness | 523.33 ms |
| Local navigation through editor readiness | 72.00 ms |

Measured on Apple M5 (arm64), macOS 27.2.1, Node.js v26.14.0, Playwright 1.65.2 and Edge 158.0.4370.45. The first phase includes browser process creation and opening the isolated context and tab. Both phases end when Playwright reads the initialized editor. The OS filesystem cache stays in its normal state.
