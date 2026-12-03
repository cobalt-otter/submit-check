import assert from "node:assert/strict";
import { access } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { createRequire } from "node:module";
import { chromium } from "@playwright/test";

const RUNS = 5;
const pageURL = new URL("../dist/SubmitCheck.html", import.meta.url);
const channel = process.env.SUBMITCHECK_CHROMIUM_CHANNEL;
const launchOptions = { headless: true, ...(channel ? { channel } : {}) };
const require = createRequire(import.meta.url);

function median(samples) {
  const ordered = [...samples].sort((first, second) => first - second);
  return Number(ordered[Math.floor(ordered.length / 2)].toFixed(2));
}

async function sample() {
  const started = performance.now();
  const browser = await chromium.launch(launchOptions);
  try {
    const context = await browser.newContext({ offline: true });
    const page = await context.newPage();
    const unexpectedRequests = [];
    const pageErrors = [];

    page.on("request", (request) => {
      const url = request.url();
      if (url !== pageURL.href && !url.startsWith("data:")) unexpectedRequests.push(url);
    });
    page.on("pageerror", (error) => pageErrors.push(error.message));

    const navigating = performance.now();
    await page.goto(pageURL.href, { waitUntil: "domcontentloaded", timeout: 10_000 });
    const value = await page.locator("#rules-json").inputValue({ timeout: 10_000 });
    const ready = performance.now();

    assert.equal(page.url(), pageURL.href);
    assert.equal(JSON.parse(value).version, 2, "The rules editor did not initialize");
    assert.deepEqual(unexpectedRequests, [], "Standalone start reached a resource outside the page");
    assert.deepEqual(pageErrors, [], "Standalone start reported page errors");

    return { version: browser.version(), launchMs: ready - started, navigationMs: ready - navigating };
  } finally {
    await browser.close();
  }
}

try {
  await access(pageURL);
} catch (cause) {
  throw new Error("Build the standalone page with python3 scripts/build.py before benchmarking it.", { cause });
}

const samples = [];
for (let run = 0; run < RUNS; run += 1) {
  samples.push(await sample());
}
assert.ok(samples.every(({ version }) => version === samples[0].version));

console.log(JSON.stringify({
  platform: process.platform,
  architecture: process.arch,
  node: process.version,
  playwright: require("@playwright/test/package.json").version,
  channel: channel ?? "Chromium bundled with Playwright",
  browserVersion: samples[0].version,
  samplesPerCase: RUNS,
  launchToReadyMedianMs: median(samples.map(({ launchMs }) => launchMs)),
  navigateToReadyMedianMs: median(samples.map(({ navigationMs }) => navigationMs)),
}, null, 2));
