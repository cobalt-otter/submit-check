'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const receiptApi = require('../receipt.js');
const { create, toCsv, repairText, validateBackup, serializeBackup, toIcs } = receiptApi;

function zipRun(overrides = {}) {
  return {
    rules: { version: 1, requiredFiles: ['Report.pdf'] },
    metadata: {
      archiveSize: 219,
      entries: [
        { name: 'Team/', size: 0, compressedSize: 0, directory: true },
        { name: 'Team/Report.pdf', size: 5, compressedSize: 5, directory: false },
      ],
    },
    rows: [
      { code: 'required-file', status: 'pass', title: 'Required file', detail: 'Report.pdf is listed.', fix: '' },
      { code: 'content-integrity', status: 'unchecked', title: 'Member content', detail: 'Metadata only.', fix: '' },
    ],
    state: 'pass',
    sourceName: '/private/sample/Team.zip',
    checkedAt: '2026-12-03T12:00:00.000Z',
    language: 'en',
    ...overrides,
  };
}

function failRun(overrides = {}) {
  return zipRun({
    rows: [
      { code: 'required-file', status: 'fail', title: 'Missing report', detail: 'Need Report.pdf', fix: 'Add it' },
      { code: 'content-integrity', status: 'unchecked', title: 'Member content', detail: 'Metadata only.', fix: '' },
    ],
    state: 'fail',
    ...overrides,
  });
}

function backupOf(receipts) {
  return JSON.parse(serializeBackup(receipts));
}

function unfold(ics) {
  assert.ok(ics.endsWith('\r\n'));
  const withoutCrlf = ics.slice(0, -2).replace(/\r\n/g, '');
  assert.equal(withoutCrlf.includes('\n'), false, 'bare LF found');
  assert.equal(withoutCrlf.includes('\r'), false, 'bare CR found');
  return ics.slice(0, -2).replace(/\r\n[ \t]/g, '').split('\r\n');
}

test('1: backup round-trip is lossless, detached and canonical', () => {
  const pass = create(zipRun());
  const directory = create(zipRun({
    metadata: {
      source: 'directory', rootName: 'Team', archiveSize: null,
      entries: [{ name: 'Report.pdf', size: 5, compressedSize: null, directory: false }],
    },
    sourceName: undefined, checkedAt: undefined, state: 'partial',
    rows: [{ code: 'zip-size', status: 'unchecked', title: 'ZIP size', detail: 'Folder', fix: 'Zip it' }],
  }));
  const text = serializeBackup([pass, directory]);
  assert.ok(text.endsWith('\n'));
  assert.ok(text.startsWith('{\n  "format": "submitcheck-receipt-backup"'));
  const restored = validateBackup(JSON.parse(text));
  assert.deepEqual(restored.receipts, [pass, directory]);
  assert.equal(Object.hasOwn(restored.receipts[1], 'checkedAt'), false);

  restored.receipts[0].checks[0].title = 'mutated';
  restored.receipts[0].rules.requiredFiles.push('other.pdf');
  assert.equal(pass.checks[0].title, 'Required file');
  assert.deepEqual(pass.rules.requiredFiles, ['Report.pdf']);
  assert.equal(serializeBackup({ receipts: [pass, directory] }), text);
});

test('2: backup rejects unknown envelope/receipt/source/check fields and schema versions', () => {
  const base = create(zipRun());
  const envelopeBad = { ...backupOf([base]), extra: true };
  assert.throws(() => validateBackup(envelopeBad), /Invalid backup/);
  assert.throws(() => validateBackup({ ...backupOf([base]), schemaVersion: 2 }), /schemaVersion/);
  assert.throws(() => validateBackup({ ...backupOf([base]), format: 'other' }), /format/);

  for (const mutate of [
    (b) => { b.receipts[0].extra = 1; },
    (b) => { b.receipts[0].source.extra = 1; },
    (b) => { b.receipts[0].checks[0].extra = 1; },
    (b) => { b.receipts[0].schemaVersion = 2; },
    (b) => { b.receipts[0].language = 'fr'; },
    (b) => { b.receipts[0].checkedAt = '2026-12-03'; },
  ]) {
    const candidate = JSON.parse(serializeBackup([base]));
    mutate(candidate);
    assert.throws(() => validateBackup(candidate), /Invalid backup/);
  }
});

test('3: __proto__, prototype and constructor keys are rejected without polluting Object.prototype', () => {
  const base = create(zipRun());
  const poisonedEnvelope = JSON.parse('{"format":"submitcheck-receipt-backup","schemaVersion":1,"receipts":[],"__proto__":{"polluted":true}}');
  assert.throws(() => validateBackup(poisonedEnvelope), /forbidden key/);

  for (const key of ['__proto__', 'prototype', 'constructor']) {
    const candidate = backupOf([base]);
    candidate.receipts[0].rules = JSON.parse('{"version":1,"' + key + '":{"polluted":true}}');
    assert.throws(() => validateBackup(candidate), /forbidden key/);
  }
  assert.equal({}.polluted, undefined);
});

test('4: getters, cycles, sparse arrays, symbols and non-JSON primitives are rejected safely', () => {
  const base = create(zipRun());
  let getterRan = false;
  const getterObject = backupOf([base]);
  Object.defineProperty(getterObject, 'extra', {
    enumerable: true,
    get() { getterRan = true; return 1; },
  });
  assert.throws(() => validateBackup(getterObject), /data properties/);
  assert.equal(getterRan, false);

  const cyclic = backupOf([base]);
  cyclic.receipts[0].rules.self = cyclic.receipts[0].rules;
  assert.throws(() => validateBackup(cyclic), /cyclic/);

  const sparse = backupOf([base]);
  sparse.receipts[0].rules.list = [1];
  sparse.receipts[0].rules.list[3] = 4;
  assert.throws(() => validateBackup(sparse), /array/);

  for (const bad of [NaN, Infinity, undefined, 1n, () => 1]) {
    const candidate = backupOf([base]);
    candidate.receipts[0].rules.bad = bad;
    assert.throws(() => validateBackup(candidate), /Invalid backup/);
  }
  const symbolObject = backupOf([base]);
  symbolObject.receipts[0].rules[Symbol('x')] = 1;
  assert.throws(() => validateBackup(symbolObject), /symbol/);
});

test('5: deeply nested objects fail at the depth ceiling without overflowing the stack', () => {
  const candidate = backupOf([create(zipRun())]);
  let node = { leaf: true };
  for (let index = 0; index < 30; index += 1) node = { next: node };
  candidate.receipts[0].rules.nested = node;
  assert.throws(() => validateBackup(candidate), /nesting is too deep/);
});

test('6: receipt count, UTF-8 byte and field-length limits are enforced', () => {
  const base = create(zipRun());
  assert.throws(() => validateBackup({ format: 'submitcheck-receipt-backup', schemaVersion: 1, receipts: Array(33).fill(base) }),
    /receipts count/);

  const exactCount = validateBackup({ format: 'submitcheck-receipt-backup', schemaVersion: 1, receipts: Array(32).fill(base) });
  assert.equal(exactCount.receipts.length, 32);

  const tooManyBytes = backupOf([base]);
  tooManyBytes.receipts[0].rules.extra = Array.from({ length: 30 }, () => 'x'.repeat(20000));
  assert.throws(() => validateBackup(tooManyBytes), /byte limit/);

  const longCell = backupOf([base]);
  longCell.receipts[0].checks[0].detail = 'x'.repeat(32769);
  assert.throws(() => validateBackup(longCell), /check\.detail/);
});

test('7: unpaired UTF-16 surrogates are rejected while valid surrogate pairs survive', () => {
  const base = create(zipRun());
  for (const lone of ['\uD800', '\uDC00', 'ok\uD800tail', 'ok\uDC00tail']) {
    const candidate = backupOf([base]);
    candidate.receipts[0].checks[0].title = lone;
    assert.throws(() => validateBackup(candidate), /surrogate/);
    const rulesCandidate = backupOf([base]);
    rulesCandidate.receipts[0].rules.label = lone;
    assert.throws(() => validateBackup(rulesCandidate), /surrogate/);
  }
  const pair = backupOf([base]);
  pair.receipts[0].checks[0].title = '提交 😀 完成';
  assert.deepEqual(validateBackup(pair).receipts[0].checks[0].title, '提交 😀 完成');
});

test('8: numeric bounds, source consistency, canonical dates and rule versions are checked', () => {
  const base = create(zipRun());
  const cases = [
    (b) => { b.receipts[0].source.archiveSize = 21; },
    (b) => { b.receipts[0].source.archiveSize = null; },
    (b) => { b.receipts[0].source.entryCount = 1001; },
    (b) => { b.receipts[0].source.fileCount = 99; },
    (b) => { b.receipts[0].source.totalFileSize = -1; },
    (b) => { b.receipts[0].source.sizeBasis = 'browser-reported'; },
    (b) => { b.receipts[0].checkedAt = '2026-02-30T00:00:00.000Z'; },
    (b) => { b.receipts[0].rules.version = 3; },
    (b) => { b.receipts[0].checks = []; },
    (b) => { b.receipts[0].checks[0].status = 'unknown'; },
  ];
  for (const mutate of cases) {
    const candidate = backupOf([base]);
    mutate(candidate);
    assert.throws(() => validateBackup(candidate), /Invalid backup/);
  }
});

test('9: repeated validation/serialization is byte-for-byte idempotent and does not mutate input', () => {
  const input = backupOf([create(failRun())]);
  const before = JSON.stringify(input);
  const once = serializeBackup(input.receipts);
  const validated = validateBackup(JSON.parse(once));
  const twice = serializeBackup(validated.receipts);
  const third = serializeBackup(validateBackup(JSON.parse(twice)).receipts);
  assert.equal(once, twice);
  assert.equal(twice, third);
  assert.deepEqual(validateBackup(validated), validated);
  assert.equal(JSON.stringify(input), before);
});

test('10: JSON backup preserves exact strings that CSV intentionally neutralizes', () => {
  const rawTitle = '=HYPERLINK("http://invalid")';
  const rawDetail = '  @cmd, "quoted"\n第二行 😀';
  const receipt = create(failRun({
    rows: [{ code: 'required-file', status: 'fail', title: rawTitle, detail: rawDetail, fix: '+sum(A1)' }],
  }));
  const restored = validateBackup(JSON.parse(serializeBackup([receipt]))).receipts[0];
  assert.equal(restored.checks[0].title, rawTitle);
  assert.equal(restored.checks[0].detail, rawDetail);
  assert.equal(restored.checks[0].fix, '+sum(A1)');

  const csv = toCsv(restored);
  assert.equal(csv.charCodeAt(0), 0xFEFF);
  assert.ok(csv.includes('"\'=HYPERLINK(""http://invalid"")"'));
  assert.ok(csv.includes('"\'+sum(A1)"'));
});

test('11: backup UI markup, handlers and bilingual strings are wired', () => {
  const root = path.join(__dirname, '..');
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const app = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
  require('../ui-strings.js');
  for (const id of ['receipt-backup-export', 'receipt-backup-import', 'receipt-backup-file',
    'receipt-backup-selected', 'receipt-backup-item', 'receipt-backup-clear']) {
    assert.ok(html.includes('id="' + id + '"'), id);
    assert.ok(app.includes("element('" + id + "')"), id);
  }
  assert.match(app, /SubmitReceipt\.validateBackup\(raw\)/);
  assert.match(app, /SubmitReceipt\.serializeBackup\(/);
  assert.ok(html.indexOf('src="receipt.js"') < html.indexOf('src="app.js"'));
  for (const key of ['receiptBackupHeading', 'receiptBackupExport', 'receiptBackupImport', 'receiptBackupInvalid']) {
    assert.ok(globalThis.SubmitCopy['zh-CN'][key]);
    assert.ok(globalThis.SubmitCopy.en[key]);
  }
});

test('12: toIcs emits deterministic RFC 5545 calendar structure and 15-minute UTC times', () => {
  const receipt = create(zipRun());
  const ics = toIcs(receipt, '2027-01-15T09:30:00Z');
  const lines = unfold(ics);
  assert.equal(lines.filter((line) => line === 'BEGIN:VCALENDAR').length, 1);
  assert.equal(lines.filter((line) => line === 'BEGIN:VEVENT').length, 1);
  assert.equal(lines.filter((line) => line === 'BEGIN:VALARM').length, 1);
  assert.ok(lines.includes('VERSION:2.0'));
  assert.ok(lines.includes('DTSTAMP:20261203T120000Z'));
  assert.ok(lines.includes('DTSTART:20270115T093000Z'));
  assert.ok(lines.includes('DTEND:20270115T094500Z'));
  assert.ok(lines.includes('TRIGGER:-PT1H'));
  assert.ok(lines.some((line) => line.startsWith('UID:submitcheck-') && line.endsWith('@submitcheck.local')));
  assert.match(lines.find((line) => line.startsWith('DESCRIPTION:')), /No failing or unfinished/);
  for (const physical of ics.slice(0, -2).split('\r\n')) {
    assert.ok(Buffer.byteLength(physical, 'utf8') <= 75);
  }
});

test('13: ICS TEXT escaping neutralizes backslash, semicolon, comma, newline and property injection', () => {
  const receipt = create(failRun({
    rows: [{
      code: 'required-file', status: 'fail',
      title: 'Fix C:\\tmp; draft,one\nBEGIN:VEVENT',
      detail: 'ignore\r\nEND:VEVENT', fix: 'Use \\ and , and ;\rnext',
    }],
  }));
  const ics = toIcs(receipt, '2027-03-01T12:00:00.000Z');
  const lines = unfold(ics);
  assert.equal(lines.filter((line) => line === 'BEGIN:VEVENT').length, 1);
  assert.equal(lines.filter((line) => line === 'END:VEVENT').length, 1);
  const description = lines.find((line) => line.startsWith('DESCRIPTION:'));
  assert.ok(description.includes('\\\\'), 'backslash not doubled');
  assert.ok(description.includes('\\;'), 'semicolon not escaped');
  assert.ok(description.includes('\\,'), 'comma not escaped');
  assert.ok(description.includes('\\n'), 'newline not escaped as literal \\n');
});

test('14: folding respects 75 UTF-8 octets on every physical line and never splits code points', () => {
  const repeated = '中😀✓é'.repeat(45);
  const receipt = create(failRun({
    rows: [{ code: 'extension', status: 'fail', title: repeated, detail: '详情'.repeat(100), fix: '修复😀'.repeat(80) }],
  }));
  const ics = toIcs(receipt, '2027-04-01T08:00:00Z');
  const physical = ics.slice(0, -2).split('\r\n');
  assert.ok(physical.some((line, index) => index > 0 && line.startsWith(' ')));
  for (const line of physical) {
    assert.ok(line.length > 0);
    assert.ok(Buffer.byteLength(line, 'utf8') <= 75, String(Buffer.byteLength(line, 'utf8')) + ': ' + line.slice(0, 30));
    assert.equal(Buffer.from(line, 'utf8').toString('utf8'), line, 'line contains a broken surrogate half');
  }
  const description = unfold(ics).find((line) => line.startsWith('DESCRIPTION:'));
  assert.ok(description.includes(repeated), 'unfolding did not restore exact CJK/emoji sequence');
});

test('15: toIcs is deterministic and equivalent timezone spellings produce identical UIDs and bytes', () => {
  const receipt = create(failRun());
  const utc = toIcs(receipt, '2027-01-15T09:30:00Z');
  const offset = toIcs(receipt, '2027-01-15T18:30:00+09:00');
  const dateObject = toIcs(receipt, new Date('2027-01-15T09:30:00.000Z'));
  assert.equal(utc, offset);
  assert.equal(utc, dateObject);
  const later = toIcs(receipt, '2027-01-15T09:31:00Z');
  assert.notEqual(utc.match(/UID:[^\r]+/)[0], later.match(/UID:[^\r]+/)[0]);
});

test('16: invalid, timezone-less, non-ISO and out-of-range dueAt values are rejected', () => {
  const receipt = create(failRun());
  for (const due of ['', '2027-01-15', '2027-01-15 09:30', 'not-a-date', '1969-12-31T23:59:59Z',
    '9999-12-31T23:59:59Z', 123, null, undefined, new Date(NaN)]) {
    assert.throws(() => toIcs(receipt, due), /dueAt/);
  }
});

test('17: toIcs bounds long checklists and replaces lone surrogates with U+FFFD', () => {
  const rows = Array.from({ length: 120 }, (_, index) => ({
    code: 'required-file', status: 'fail',
    title: index === 0 ? 'bad\uD800title' : 'Failure ' + index, detail: '', fix: '',
  }));
  const receipt = create(failRun({ rows }));
  const ics = toIcs(receipt, '2027-05-01T10:00:00Z');
  assert.equal(ics.includes('\uD800'), false);
  assert.ok(ics.includes('\uFFFD'));
  const description = unfold(ics).find((line) => line.startsWith('DESCRIPTION:'));
  assert.ok(description.includes('+20 additional item'));
});

test('18: R1 toCsv 32KiB cap and R2 repairText behavior remain unchanged', () => {
  const dirty = create(failRun({
    rows: [
      { code: 'required-file', status: 'fail', title: '=1+1\x00', detail: 'a'.repeat(33000) + '\x01', fix: 'Add it' },
      { code: 'content-integrity', status: 'unchecked', title: 'Content', detail: '', fix: '' },
    ],
  }));
  const csv = toCsv(dirty);
  assert.equal(csv.charCodeAt(0), 0xFEFF);
  assert.equal(csv.includes('\x00') || csv.includes('\x01'), false);
  assert.ok(csv.includes('"\'=1+1"'));
  assert.ok(csv.includes('[truncated]'));

  const list = repairText(dirty);
  assert.equal(list, repairText(dirty));
  assert.match(list, /Repair checklist/);
  assert.match(list, /=1\+1/);
  assert.match(list, /Add it/);
  assert.match(repairText(create(zipRun())), /No failing items\./);
});

test('19: ICS button label, state handling and click handler are wired bilingually', () => {
  const root = path.join(__dirname, '..');
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const app = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
  require('../ui-strings.js');
  assert.match(html, /id="receipt-due"[^>]*type="datetime-local"/);
  assert.match(html, /id="receipt-ics"[^>]*data-copy="receiptIcs"/);
  assert.match(app, /element\('receipt-ics'\)\.disabled = !receipt/);
  assert.match(app, /SubmitReceipt\.toIcs\(receipt, due\.toISOString\(\)\)/);
  assert.match(app, /'text\/calendar;charset=utf-8'/);
  assert.ok(globalThis.SubmitCopy['zh-CN'].receiptIcs);
  assert.ok(globalThis.SubmitCopy.en.receiptIcs);
  assert.ok(globalThis.SubmitCopy.zh === undefined);
  assert.equal(globalThis.SubmitCopy['zh-CN'].receiptDueRequired.length > 0, true);
  assert.equal(globalThis.SubmitCopy.en.receiptDueRequired.length > 0, true);
});