import assert from 'node:assert/strict';
import { access, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import { startBrowser, waitFor } from './browser.cdp.mjs';

const project = fileURLToPath(new URL('..', import.meta.url));
const appUrl = pathToFileURL(join(project, 'index.html')).href;
const sample = name => join(project, 'examples', name);
const templateName = 'rules-template.json';

async function targetCenter(page, selector) {
  const point = await page.evaluate(targetSelector => {
    const target = document.querySelector(targetSelector);
    if (!target) return null;
    target.scrollIntoView({ block: 'center' });
    const box = target.getBoundingClientRect();
    return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
  }, selector);
  assert.ok(point, selector + ' must be visible');
  return point;
}

async function click(page, selector) {
  const position = await targetCenter(page, selector);
  await page.command('Input.dispatchMouseEvent', { type: 'mousePressed', ...position, button: 'left', clickCount: 1 });
  await page.command('Input.dispatchMouseEvent', { type: 'mouseReleased', ...position, button: 'left', clickCount: 1 });
}

async function press(page, key, windowsVirtualKeyCode, text) {
  const params = { key, code: key, windowsVirtualKeyCode };
  await page.command('Input.dispatchKeyEvent', {
    ...params,
    type: text ? 'keyDown' : 'rawKeyDown',
    text,
  });
  await page.command('Input.dispatchKeyEvent', { ...params, type: 'keyUp' });
}

async function choose(page, selector, path) {
  const { root } = await page.command('DOM.getDocument', { depth: 0 });
  const { nodeId } = await page.command('DOM.querySelector', { nodeId: root.nodeId, selector });
  assert.ok(nodeId, 'File input missing for ' + selector);
  await page.command('DOM.setFileInputFiles', { nodeId, files: [path] });
}

async function dropFile(page, selector, path) {
  const position = await targetCenter(page, selector);
  const data = { items: [], files: [path], dragOperationsMask: 1 };
  for (const type of ['dragEnter', 'dragOver', 'drop']) {
    await page.command('Input.dispatchDragEvent', { type, ...position, data });
  }
}

async function snapshot(page) {
  return page.evaluate(() => ({
    state: document.querySelector('#summary')?.dataset.state,
    rows: [...document.querySelectorAll('#results li[data-status]')].map(row => ({
      status: row.dataset.status,
      text: row.innerText,
    })),
  }));
}

async function expectState(page, expected) {
  let last;
  await waitFor(async () => {
    last = await snapshot(page);
    return last.state === expected;
  }, '#summary[data-state=' + expected + ']').catch(error => {
    assert.equal(last?.state, expected, error.message + '. Result rows: ' + JSON.stringify(last?.rows));
    throw error;
  });
  return last.rows;
}

function expectRow(rows, status, label) {
  assert.ok(
    rows.some(row => row.status === status && (!label || label.test(row.text))),
    'Expected a ' + status + ' row matching ' + (label || 'any text') + '. Rows: ' + JSON.stringify(rows),
  );
}

function monitorCsp() {
  window.blockedNetworkAttempts = [];
  addEventListener('securitypolicyviolation', event => {
    if (/^(https?|wss?):/i.test(event.blockedURI)) window.blockedNetworkAttempts.push(event.blockedURI);
  });
}

test('SubmitCheck browser acceptance from index.html', async t => {
  const { control, page, profile } = await startBrowser(project, t);
  const browserVersion = await control.command('Browser.getVersion');
  t.diagnostic('Browser: ' + browserVersion.userAgent);

  const requests = [];
  page.on('Network.requestWillBeSent', event => requests.push(event.request.url));
  page.on('Network.webSocketCreated', event => requests.push(event.url));
  page.on('Network.webTransportCreated', event => requests.push(event.url));
  await page.command('Network.enable');
  await page.command('Network.setCacheDisabled', { cacheDisabled: true });
  await page.command('Page.enable');
  await page.command('Page.addScriptToEvaluateOnNewDocument', {
    source: '(' + monitorCsp.toString() + ')()',
  });

  const navigation = await page.command('Page.navigate', { url: appUrl });
  assert.equal(navigation.errorText, undefined, 'index.html must open directly as a file');
  await waitFor(
    () => page.evaluate(url => document.readyState === 'complete' && location.href === url, appUrl),
    'index.html to load',
  );
  await expectState(page, 'waiting');
  assert.ok(requests.includes(appUrl), 'Network recording must observe the initial page request.');

  const downloadedTemplate = join(profile, templateName);
  await t.test('the teacher downloads an editable JSON template', async () => {
    await control.command('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: profile });
    await click(page, '#template-download');
    await waitFor(() => access(downloadedTemplate).then(() => true, () => false), 'template download');
    const downloaded = JSON.parse(await readFile(downloadedTemplate, 'utf8'));
    assert.deepEqual(downloaded, {
      version: 1,
      requiredFiles: ['report.pdf', 'declaration.pdf'],
      allowedExtensions: ['.pdf', '.txt'],
      maxFileBytes: 10_485_760,
      maxZipBytes: 20_971_520,
      topLevel: 'root',
    });
  });

  const requestStart = requests.length;
  const blockedStart = await page.evaluate(() => window.blockedNetworkAttempts.length);
  const rulesPath = join(project, templateName);

  await t.test('Tab and Enter reach and open the rules file picker', async () => {
    let focused = false;
    for (let i = 0; i < 10 && !focused; i += 1) {
      await press(page, 'Tab', 9);
      focused = await page.evaluate(() => Boolean(document.activeElement.closest('#rules-drop')));
    }
    assert.equal(focused, true, 'Keyboard Tab must reach the rules file picker.');
    await page.command('Page.setInterceptFileChooserDialog', { enabled: true });
    let chooser;
    const unsubscribe = page.on('Page.fileChooserOpened', event => { chooser = event; });
    try {
      await press(page, 'Enter', 13, '\r');
      await waitFor(() => chooser, 'Enter to open the rules picker');
      assert.ok(chooser.backendNodeId, 'The keyboard must open a real file control.');
      await page.command('DOM.setFileInputFiles', { backendNodeId: chooser.backendNodeId, files: [rulesPath] });
    } finally {
      unsubscribe();
      await page.command('Page.setInterceptFileChooserDialog', { enabled: false });
    }
    assert.equal(await page.evaluate(() => document.querySelector('#rules-name').textContent), templateName);
  });

  await t.test('the report and declaration pass the normal metadata checks', async () => {
    await choose(page, '#rules-file', rulesPath);
    await expectState(page, 'waiting');
    await choose(page, '#zip-file', sample('normal.zip'));
    const rows = await expectState(page, 'pass');
    expectRow(rows, 'pass');
    expectRow(rows, 'unchecked');
    assert.equal(rows.some(row => row.status === 'fail'), false);
  });

  await t.test('a missing declaration produces a named failed check', async () => {
    await choose(page, '#zip-file', sample('missing-declaration.zip'));
    expectRow(await expectState(page, 'fail'), 'fail', /declaration\.pdf/);
  });

  await t.test('an extra wrapper folder fails the root placement rule', async () => {
    await choose(page, '#zip-file', sample('wrapped.zip'));
    expectRow(await expectState(page, 'fail'), 'fail', /submission\//);
  });

  await t.test('two folders fail the root placement rule', async () => {
    await choose(page, '#zip-file', sample('multiple-folders.zip'));
    expectRow(await expectState(page, 'fail'), 'fail', /group-a|group-b/);
  });

  await t.test('a ZIP member over the declared file-size limit fails', async () => {
    await choose(page, '#zip-file', sample('over-limit.zip'));
    expectRow(await expectState(page, 'fail'), 'fail', /oversized\.txt/);
  });

  await t.test('the whole ZIP limit rejects the archive before member checks', async () => {
    await choose(page, '#zip-file', sample('normal.zip'));
    await expectState(page, 'pass');
    await choose(page, '#rules-file', sample('tight-zip-limit.json'));
    const rows = await expectState(page, 'fail');
    expectRow(rows, 'fail');
    expectRow(rows, 'unchecked');
    assert.equal(rows.some(row => row.status === 'pass'), false);
  });

  await t.test('a malformed replacement clears the previous passing checks', async () => {
    await choose(page, '#rules-file', rulesPath);
    await expectState(page, 'pass');
    await choose(page, '#zip-file', sample('malformed.zip'));
    const rows = await expectState(page, 'error');
    expectRow(rows, 'unchecked');
    assert.equal(rows.some(row => row.status === 'pass'), false);
  });

  await t.test('dropping a valid ZIP recovers from the malformed ZIP error', async () => {
    await dropFile(page, '#zip-drop', sample('normal.zip'));
    expectRow(await expectState(page, 'pass'), 'pass');
  });

  await t.test('invalid JSON clears the passing results and dropping rules restores them', async () => {
    await expectState(page, 'pass');
    const invalidRules = join(profile, 'invalid-rules.json');
    await writeFile(invalidRules, '{"version": 1,');
    await choose(page, '#rules-file', invalidRules);
    const rows = await expectState(page, 'error');
    expectRow(rows, 'unchecked');
    assert.equal(rows.some(row => row.status === 'pass'), false);

    await dropFile(page, '#rules-drop', rulesPath);
    expectRow(await expectState(page, 'pass'), 'pass');
  });

  await t.test('a 390-pixel mobile viewport fits the upload controls and results', async () => {
    await page.command('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      screenWidth: 390,
      screenHeight: 844,
      deviceScaleFactor: 2,
      mobile: true,
    });
    const widths = await page.evaluate(() => ({
      viewport: Math.round(visualViewport.width),
      scroll: document.documentElement.scrollWidth,
      controls: ['#rules-drop', '#zip-drop', '#summary'].map(selector => {
        const box = document.querySelector(selector).getBoundingClientRect();
        return { left: box.left, right: box.right, width: box.width };
      }),
    }));
    assert.equal(widths.viewport, 390);
    assert.ok(widths.scroll <= 390, 'Horizontal overflow: ' + widths.scroll);
    for (const controlRect of widths.controls) {
      assert.ok(controlRect.width > 0 && controlRect.left >= 0 && controlRect.right <= 390);
    }
    await expectState(page, 'pass');
  });

  await t.test('clear removes the results and returns focus to the rules picker', async () => {
    await click(page, '#clear');
    assert.deepEqual(await expectState(page, 'waiting'), []);
    assert.deepEqual(await page.evaluate(() => ({
      rules: document.querySelector('#rules-file').files.length,
      zip: document.querySelector('#zip-file').files.length,
      focus: document.activeElement.id,
      clearDisabled: document.querySelector('#clear').disabled,
    })), { rules: 0, zip: 0, focus: 'rules-file', clearDisabled: true });
  });

  await t.test('file selection and validation produce zero page network requests', async () => {
    await delay(400);
    const recorded = requests.slice(requestStart);
    const blocked = await page.evaluate(start => window.blockedNetworkAttempts.slice(start), blockedStart);
    assert.deepEqual(recorded, []);
    assert.deepEqual(blocked, []);
    t.diagnostic('After file selection: ' + recorded.length + ' request events, ' + blocked.length + ' blocked attempts.');
  });
});
