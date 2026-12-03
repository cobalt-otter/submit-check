import { expect, test } from '@playwright/test';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { example, legacyRules, manyFilesZip, project, serveApp, storedZip } from './matrix-fixtures.mjs';

const sourceUrl = pathToFileURL(join(project, 'index.html')).href;
const summary = page => page.locator('#summary');
const rows = (page, status) => page.locator('#results li[data-status="' + status + '"]');
const receipt = page => page.locator('#receipt-json');

function state(page, value) {
  return expect(summary(page)).toHaveAttribute('data-state', value);
}

async function openSource(page) {
  await page.goto(sourceUrl);
  await state(page, 'waiting');
}

async function chooseRules(page) {
  await page.locator('#rules-file').setInputFiles(legacyRules);
  await expect(page.locator('#rules-name')).toHaveText('rules-template.json');
}

function chooseZip(page, name) {
  return page.locator('#zip-file').setInputFiles(example(name));
}

async function downloadText(page, selector, expectedName) {
  const started = page.waitForEvent('download');
  await page.locator(selector).click();
  const download = await started;
  expect(download.suggestedFilename()).toBe(expectedName);
  return readFile(await download.path(), 'utf8');
}

async function jsonReceipt(page) {
  const text = await downloadText(page, '#receipt-json', 'submitcheck-receipt.json');
  return { text, data: JSON.parse(text) };
}

async function openDetails(page, id) {
  const details = page.locator(id);
  if (await details.getAttribute('open') === null) await details.locator(':scope > summary').click();
}

function watchTraffic(page) {
  const traffic = [];
  page.on('request', request => traffic.push(request.url()));
  page.on('websocket', socket => traffic.push(socket.url()));
  return traffic;
}

function trackCsp() {
  window.testPolicyViolations = [];
  window.addEventListener('securitypolicyviolation', event => {
    window.testPolicyViolations.push({ directive: event.effectiveDirective, blocked: event.blockedURI });
  });
}

test.beforeAll(async ({ browser, browserName }) => {
  console.log(browserName + ' ' + browser.version() + ' on ' + process.platform + '/' + process.arch);
});

test('switches the onboarding and document language by the public selector', async ({ page }) => {
  await openSource(page);
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN');
  await expect(page.locator('#language')).toBeVisible();
  await page.locator('#language').selectOption('en');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.locator('h1')).toHaveText(/[a-z]{3}/i);
  await page.locator('#language').selectOption('zh-CN');
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN');
  await expect(page.locator('h1')).toHaveText(/[\u3400-\u9fff]/);
});

for (const entry of ['source', 'standalone']) {
  test(entry + ' opens directly on disk while offline and keeps selected files local', async ({ context, page }, testInfo) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(trackCsp);
    const traffic = watchTraffic(page);
    await context.setOffline(true);
    if (entry === 'standalone') {
      const target = testInfo.outputPath('standalone', 'SubmitCheck.html');
      await mkdir(dirname(target), { recursive: true });
      await copyFile(join(project, 'dist', 'SubmitCheck.html'), target);
      await page.goto(pathToFileURL(target).href);
    } else {
      await openSource(page);
    }
    expect(new URL(page.url()).protocol).toBe('file:');
    await state(page, 'waiting');
    const afterLoad = traffic.length;

    await chooseRules(page);
    await chooseZip(page, 'normal.zip');
    await state(page, 'pass');
    await expect(rows(page, 'unchecked').first()).toBeVisible();
    await expect(rows(page, 'fail')).toHaveCount(0);
    await expect(receipt(page)).toBeEnabled();

    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    expect(traffic.slice(afterLoad)).toEqual([]);
    expect(traffic.filter(url => /^(?:https?|wss?):/i.test(url))).toEqual([]);
    expect(await page.evaluate(() => window.testPolicyViolations)).toEqual([]);
    expect(errors).toEqual([]);
    if (entry === 'standalone') {
      expect(JSON.parse(await downloadText(page, '#template-download', 'rules-template.json')).version).toBe(1);
    }
  });
}

test('served app sends no requests during validation and blocks a deliberate loopback probe', async ({ page }) => {
  const server = await serveApp();
  try {
    await page.addInitScript(trackCsp);
    const traffic = watchTraffic(page);
    await page.goto(server.url);
    await state(page, 'waiting');
    expect(traffic).toContain(server.url);
    expect(server.received).toContain('/app.js');
    const initialTraffic = traffic.length;
    const initialHits = server.received.length;

    await chooseRules(page);
    await chooseZip(page, 'normal.zip');
    await state(page, 'pass');
    expect(traffic.slice(initialTraffic)).toEqual([]);
    expect(server.received.slice(initialHits)).toEqual([]);
    expect(await page.evaluate(() => window.testPolicyViolations)).toEqual([]);

    const reached = await page.evaluate(async () => {
      try {
        await fetch('/privacy-probe');
        return true;
      } catch {
        return false;
      }
    });
    expect(reached).toBe(false);
    await expect.poll(() => page.evaluate(() => window.testPolicyViolations.map(event => event.directive)))
      .toContain('connect-src');
    expect(server.received).not.toContain('/privacy-probe');
  } finally {
    await server.close();
  }
});

test('keyboard users can reach and open both file pickers', async ({ browserName, page }) => {
  // macOS WebKit uses Option-Tab for full traversal when standard Tab is limited.
  const traverse = browserName === 'webkit' && process.platform === 'darwin' ? ['Tab', 'Alt+Tab'] : ['Tab'];
  page.on('filechooser', () => {});
  await openSource(page);
  for (const [selector, file] of [['#rules-file', legacyRules], ['#zip-file', example('normal.zip')]]) {
    const input = page.locator(selector);
    for (const key of traverse) {
      for (let attempts = 0; attempts < 20; attempts++) {
        if (await input.evaluate(element => element === document.activeElement)) break;
        await page.keyboard.press(key);
      }
    }
    await expect(input).toBeFocused();
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      page.keyboard.press('Enter'),
    ]);
    await chooser.setFiles(file);
  }
  await expect(page.locator('#rules-name')).toHaveText('rules-template.json');
  await state(page, 'pass');
});

test('renders named failures for legacy ZIP cases and recovers after a ZIP drop', async ({ page }) => {
  await openSource(page);
  await chooseRules(page);
  const cases = [
    ['missing-declaration.zip', /declaration\.pdf/],
    ['wrapped.zip', /submission\//],
    ['multiple-folders.zip', /group-a|group-b/],
    ['over-limit.zip', /oversized\.txt/],
  ];
  for (const [name, message] of cases) {
    await test.step(name, async () => {
      await chooseZip(page, name);
      await state(page, 'fail');
      await expect(rows(page, 'fail').filter({ hasText: message }).first()).toBeVisible();
    });
  }
  await page.locator('#rules-file').setInputFiles(example('tight-zip-limit.json'));
  await state(page, 'fail');
  await expect(rows(page, 'pass')).toHaveCount(0);
  await chooseRules(page);
  await chooseZip(page, 'malformed.zip');
  await state(page, 'error');
  await expect(rows(page, 'pass')).toHaveCount(0);
  await expect(receipt(page)).toBeDisabled();

  const bytes = [...await readFile(example('normal.zip'))];
  const transfer = await page.evaluateHandle(data => {
    const result = new DataTransfer();
    result.items.add(new File([Uint8Array.from(data)], 'normal.zip', { type: 'application/zip' }));
    return result;
  }, bytes);
  try {
    await page.locator('#zip-drop').dispatchEvent('drop', { dataTransfer: transfer });
    await state(page, 'pass');
  } finally {
    await transfer.dispose();
  }
});

test('editable presets, form and JSON round-trip into a metadata-only receipt', async ({ page }) => {
  await openSource(page);
  await page.locator('#language').selectOption('en');
  await openDetails(page, '#rules-editor');
  await page.locator('#rules-preset').selectOption('coursework');
  await page.locator('#apply-preset').click();
  await expect(page.locator('#required-patterns')).toHaveValue(/declaration\.pdf/);
  await chooseZip(page, 'normal.zip');
  await state(page, 'pass');

  const report = await jsonReceipt(page);
  expect(report.data).toMatchObject({
    schemaVersion: 1,
    appVersion: '1.0.1',
    scope: 'metadata-only',
    language: 'en',
    state: 'pass',
    source: { kind: 'zip', name: 'normal.zip', fileCount: 3, sizeBasis: 'zip-declared' },
    checks: expect.arrayContaining([expect.objectContaining({ code: 'content-integrity', status: 'unchecked' })]),
  });
  expect(report.text).not.toContain('%PDF-');
  expect(report.text).not.toContain('Original synthetic sample.');
  expect(report.text.includes(project)).toBe(false);
  const human = await downloadText(page, '#receipt-text', 'submitcheck-receipt.txt');
  expect(human).toMatch(/metadata/i);
  expect(human).toContain('normal.zip');

  await page.locator('#max-files').fill('2');
  await state(page, 'waiting');
  await expect(rows(page, 'pass')).toHaveCount(0);
  await expect(receipt(page)).toBeDisabled();
  await page.locator('#apply-form').click();
  await state(page, 'fail');
  expect((await jsonReceipt(page)).data.checks).toContainEqual(
    expect.objectContaining({ code: 'file-count', status: 'fail', fix: expect.stringMatching(/\S/) }),
  );
  const exported = await downloadText(page, '#export-rules', 'submitcheck-rules.json');
  expect(JSON.parse(exported)).toMatchObject({
    version: 2,
    requiredPatterns: ['report.pdf', 'declaration.pdf'],
    optionalPatterns: ['notes.txt'],
    forbiddenPatterns: ['draft-*.pdf'],
    maxFiles: 2,
  });

  await openDetails(page, '#advanced-editor');
  await page.locator('#rules-json').fill('{"version": 999}');
  await state(page, 'waiting');
  await page.locator('#apply-json').click();
  await state(page, 'error');
  await expect(receipt(page)).toBeDisabled();

  await page.locator('#rules-json').fill(JSON.stringify({ ...JSON.parse(exported), maxFiles: 3 }));
  await page.locator('#apply-json').click();
  await state(page, 'pass');
  expect((await jsonReceipt(page)).data.rules).toMatchObject({ version: 2, maxFiles: 3 });

  await page.locator('#rules-file').setInputFiles({
    name: 'imported-rules.json', mimeType: 'application/json', buffer: Buffer.from(exported),
  });
  await state(page, 'fail');
  expect((await jsonReceipt(page)).data.rules).toMatchObject({ version: 2, maxFiles: 2 });
});

for (const entry of ['index.html', 'dist/SubmitCheck.html']) {
  test(entry + ' keeps a reserved name out of applied rules and supports keyboard correction', async ({ page }) => {
    await page.goto(pathToFileURL(join(project, entry)).href);
    const language = page.locator('#language');
    await language.selectOption('en');
    await page.locator('#editor-link').press('Enter');
    await expect(page.locator('#rules-editor > summary')).toBeFocused();
    await page.locator('#apply-preset').press('Enter');

    const required = page.locator('#required-patterns');
    const feedback = page.locator('#draft-feedback');
    await required.fill('CON.pdf');
    await page.locator('#apply-form').press('Enter');
    await state(page, 'error');
    await expect(required).toBeFocused();
    await expect(required).toHaveAttribute('aria-invalid', 'true');
    await expect(required).toHaveAttribute('aria-errormessage', 'draft-feedback');
    await expect(page.locator('.form-grid-lists > #draft-feedback')).toBeVisible();
    await expect(feedback).toContainText('CON.pdf');
    await expect(feedback).toContainText(/reserved/i);
    await expect(page.locator('#export-rules')).toBeDisabled();
    await expect(receipt(page)).toBeDisabled();

    await language.focus();
    await language.selectOption('zh-CN');
    await expect(feedback).toContainText('保留');
    await expect(language).toBeFocused();
    await required.fill('CON1.pdf');
    await page.locator('#apply-form').press('Enter');
    await expect(required).not.toHaveAttribute('aria-invalid', 'true');
    await expect(page.locator('.editor-feedback > #draft-feedback')).toBeAttached();
    await expect(page.locator('#export-rules')).toBeEnabled();
    await page.locator('#zip-file').setInputFiles({
      name: 'coursework.zip', mimeType: 'application/zip', buffer: storedZip(['CON1.pdf']),
    });
    await state(page, 'pass');
    expect((await jsonReceipt(page)).data.rules.requiredPatterns).toEqual(['CON1.pdf']);
  });
}

test('checks legacy required filenames on import and in the advanced JSON editor', async ({ page }) => {
  await openSource(page);
  await page.locator('#language').selectOption('en');
  const rules = { ...JSON.parse(await readFile(legacyRules, 'utf8')), requiredFiles: ['CON.pdf'] };
  await page.locator('#rules-file').setInputFiles({
    name: 'coursework.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(rules)),
  });
  await state(page, 'error');
  await expect(page.locator('#status-detail')).toContainText('CON.pdf');
  await expect(page.locator('#export-rules')).toBeDisabled();

  await page.locator('#editor-link').press('Enter');
  await page.locator('#advanced-editor > summary').press('Enter');
  const json = page.locator('#rules-json');
  await json.fill(JSON.stringify(rules));
  await page.locator('#apply-json').press('Enter');
  await state(page, 'error');
  await expect(json).toBeFocused();
  await expect(page.locator('.advanced-body > #draft-feedback')).toContainText(/reserved/i);
  await json.fill(JSON.stringify({ ...rules, requiredFiles: ['CON1.pdf'] }));
  await page.locator('#apply-json').press('Enter');
  await expect(page.locator('#export-rules')).toBeEnabled();
});

test('preserves pending form and JSON drafts when the other editor is open', async ({ page }) => {
  await openSource(page);
  await openDetails(page, '#rules-editor');
  await page.locator('#rules-preset').selectOption('coursework');
  await page.locator('#apply-preset').click();
  await openDetails(page, '#advanced-editor');
  await chooseZip(page, 'normal.zip');
  await state(page, 'pass');

  const maxFiles = page.locator('#max-files');
  const json = page.locator('#rules-json');
  const applyForm = page.locator('#apply-form');
  const applyJson = page.locator('#apply-json');
  await maxFiles.fill('2');
  await state(page, 'waiting');
  await expect(maxFiles).toHaveValue('2');
  await expect(json).not.toBeEditable();
  await expect(applyJson).toBeDisabled();
  await expect(receipt(page)).toBeDisabled();
  await applyForm.click();
  await state(page, 'fail');
  await expect(json).toBeEditable();

  const incomplete = '{"version": 2,';
  await json.fill(incomplete);
  await state(page, 'waiting');
  await expect(json).toHaveValue(incomplete);
  await expect(maxFiles).toBeDisabled();
  await expect(applyForm).toBeDisabled();
  await expect(receipt(page)).toBeDisabled();
  await page.locator('#revert-draft').click();
  await state(page, 'fail');
  await expect(maxFiles).toBeEditable();
  expect(JSON.parse(await json.inputValue()).maxFiles).toBe(2);
});

test('clears the preceding result when a replacement is cancelled', async ({ page }, testInfo) => {
  await openSource(page);
  await chooseRules(page);
  await chooseZip(page, 'normal.zip');
  await state(page, 'pass');

  // Hold just the first real ZIP metadata read so cancellation is deterministic on fast runners.
  await page.evaluate(() => {
    const originalRead = Blob.prototype.arrayBuffer;
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    window.testZipRead = { started: false, resumed: false, release };
    Blob.prototype.arrayBuffer = async function () {
      Blob.prototype.arrayBuffer = originalRead;
      window.testZipRead.started = true;
      await gate;
      try {
        return await originalRead.call(this);
      } finally {
        window.testZipRead.resumed = true;
      }
    };
  });
  const large = testInfo.outputPath('many-files.zip');
  await mkdir(dirname(large), { recursive: true });
  await writeFile(large, manyFilesZip(600));
  await page.locator('#zip-file').setInputFiles(large);
  await expect.poll(() => page.evaluate(() => window.testZipRead.started)).toBe(true);
  await state(page, 'running');
  await expect(page.locator('#scan-progress')).toBeVisible();
  await expect(receipt(page)).toBeDisabled();
  await expect(rows(page, 'pass')).toHaveCount(0);
  await page.locator('#cancel-check').click();
  await state(page, 'cancelled');

  await page.evaluate(() => window.testZipRead.release());
  await expect.poll(() => page.evaluate(() => window.testZipRead.resumed)).toBe(true);
  await state(page, 'cancelled');
  await expect(receipt(page)).toBeDisabled();
  await page.locator('#retry-check').click();
  await state(page, 'pass');
});

test('over-cap archives have no passing check or downloadable receipt', async ({ page }, testInfo) => {
  await openSource(page);
  await chooseRules(page);
  const large = testInfo.outputPath('over-cap.zip');
  await mkdir(dirname(large), { recursive: true });
  await writeFile(large, manyFilesZip(1_001));
  await page.locator('#zip-file').setInputFiles(large);
  await state(page, 'error');
  await expect(rows(page, 'pass')).toHaveCount(0);
  await expect(receipt(page)).toBeDisabled();
});

test('forbidden archive paths produce a failure with a repair hint', async ({ page }) => {
  await openSource(page);
  await openDetails(page, '#rules-editor');
  await page.locator('#rules-preset').selectOption('coursework');
  await page.locator('#apply-preset').click();
  await page.locator('#zip-file').setInputFiles({
    name: 'mailed-by-mistake.zip',
    mimeType: 'application/zip',
    buffer: storedZip(['report.pdf', 'declaration.pdf', 'draft-plan.pdf']),
  });
  await state(page, 'fail');
  expect((await jsonReceipt(page)).data.checks).toContainEqual(
    expect.objectContaining({
      code: 'forbidden-pattern',
      status: 'fail',
      detail: expect.stringMatching(/draft-plan\.pdf/),
      fix: expect.stringMatching(/\S/),
    }),
  );
});

test('directory picker uses browser file metadata and marks ZIP checks incomplete', async ({ page }, testInfo) => {
  await openSource(page);
  const directory = page.locator('#directory-file');
  const supported = await directory.evaluate(input => 'webkitdirectory' in input);
  await expect(page.locator('#directory-fallback')).toBeVisible();
  if (!supported) {
    testInfo.annotations.push({ type: 'picker capability', description: 'The engine exposes ZIP-only fallback.' });
    await expect(directory).toBeHidden();
    await expect(page.locator('#zip-drop')).toBeVisible();
    return;
  }

  await chooseRules(page);
  const folder = testInfo.outputPath('synthetic-submission');
  await mkdir(folder, { recursive: true });
  for (const name of ['report.pdf', 'declaration.pdf']) {
    await writeFile(join(folder, name), 'Synthetic file used for metadata only.');
  }
  await directory.setInputFiles(folder);
  await state(page, 'partial');
  const report = await jsonReceipt(page);
  expect(report.data).toMatchObject({
    scope: 'metadata-only',
    state: 'partial',
    source: { kind: 'directory', fileCount: 2, sizeBasis: 'browser-reported' },
    checks: expect.arrayContaining([expect.objectContaining({ code: 'zip-size', status: 'unchecked' })]),
  });
  expect(report.text).not.toContain('Synthetic file used for metadata only.');
});

test('renders ZIP guidance when the folder picker capability is absent', async ({ page }) => {
  // The checked engine still runs the real app. Only the optional DOM capability is removed.
  await page.addInitScript(() => {
    delete HTMLInputElement.prototype.webkitdirectory;
  });
  await openSource(page);
  expect(await page.locator('#directory-file').evaluate(input => 'webkitdirectory' in input)).toBe(false);
  await expect(page.locator('#directory-file')).toBeHidden();
  await expect(page.locator('#directory-fallback')).toHaveText(/ZIP/i);
  await chooseRules(page);
  await chooseZip(page, 'normal.zip');
  await state(page, 'pass');
});

test('file selection and results fit a 390-pixel viewport', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openSource(page);
  await chooseRules(page);
  await chooseZip(page, 'missing-declaration.zip');
  await state(page, 'fail');
  await expect(rows(page, 'fail').filter({ hasText: 'declaration.pdf' }).first()).toBeVisible();
  const layout = await page.evaluate(() => ({
    width: document.documentElement.clientWidth,
    scroll: document.documentElement.scrollWidth,
    controls: ['#rules-drop', '#zip-drop', '#summary'].map(selector => {
      const { left, right, width } = document.querySelector(selector).getBoundingClientRect();
      return { left, right, width };
    }),
  }));
  expect(layout.width).toBe(390);
  expect(layout.scroll).toBeLessThanOrEqual(layout.width);
  for (const box of layout.controls) {
    expect(box.left).toBeGreaterThanOrEqual(0);
    expect(box.right).toBeLessThanOrEqual(layout.width);
    expect(box.width).toBeGreaterThan(0);
  }
});
