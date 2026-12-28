const assert = require('node:assert/strict');
const test = require('node:test');

const create = (...args) => require('../receipt.js').create(...args);
const toText = (...args) => require('../receipt.js').toText(...args);
const toCsv = (...args) => require('../receipt.js').toCsv(...args);

function zipRun(overrides = {}) {
  return {
    rules: { version: 1, requiredFiles: ['Report.pdf'] },
    metadata: {
      archiveSize: 219,
      entries: [
        { name: 'Team/', size: 0, compressedSize: 0, directory: true },
        { name: 'Team/Report.pdf', size: 5, compressedSize: 5, directory: false, body: 'discard this bytes marker' },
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

test('captures applied rules, safe source and findings as a portable metadata-only receipt', () => {
  const input = zipRun();
  const receipt = create(input);
  const serialized = JSON.stringify(receipt);
  const saved = JSON.parse(serialized);

  assert.equal(saved.state, 'pass');
  assert.equal(saved.scope, 'metadata-only');
  assert.equal(saved.checkedAt, '2026-12-03T12:00:00.000Z');
  assert.deepEqual(saved.rules, { version: 1, requiredFiles: ['Report.pdf'] });
  assert.deepEqual(saved.source, {
    kind: 'zip', name: 'Team.zip', archiveSize: 219,
    entryCount: 2, fileCount: 1, totalFileSize: 5, sizeBasis: 'zip-declared',
  });
  assert.equal(saved.checks[1].status, 'unchecked');
  assert.doesNotMatch(serialized, /\/private\/sample|discard this bytes marker|Team\/Report\.pdf/);
  assert.match(saved.limitations.join(' '), /decompressed.*CRC.*content/i);
  input.rules.requiredFiles.push('another.pdf');
  input.rows[0].detail = 'changed';
  assert.deepEqual(receipt.rules.requiredFiles, ['Report.pdf']);
  assert.equal(receipt.checks[0].detail, 'Report.pdf is listed.');
});

test('generates a readable summary and applied rules in the selected language', () => {
  const english = toText(create(zipRun()));
  const chinese = toText(create(zipRun({
    language: 'zh-CN', rows: [
      { code: 'required-file', status: 'pass', title: '必需文件', detail: '已列出 Report.pdf。', fix: '' },
      { code: 'content-integrity', status: 'unchecked', title: '成员内容', detail: '只检查元数据。', fix: '' },
    ],
  })));

  assert.match(english, /passed.*metadata/i);
  assert.match(english, /Report\.pdf/);
  assert.match(english, /"requiredFiles"/);
  assert.match(english, /CRC/);
  assert.doesNotMatch(english, /\/private\/sample/);
  assert.match(chinese, /通过.*元数据/);
  assert.match(chinese, /未检查/);
});

test('requires a completed, consistent result before producing a receipt', () => {
  const fail = { code: 'extension', status: 'fail', title: 'Extensions', detail: 'Unknown extension', fix: 'Export a PDF.' };
  const unchecked = { ...fail, status: 'unchecked' };

  assert.throws(() => create(zipRun({ state: 'cancelled' })));
  assert.throws(() => create(zipRun({ metadata: null })));
  assert.throws(() => create(zipRun({ rows: [] })));
  assert.throws(() => create(zipRun({ rows: [fail] })));
  assert.throws(() => create(zipRun({ rows: [unchecked] })));
  assert.equal(create(zipRun({ rows: [unchecked], state: 'partial' })).state, 'partial');
  assert.match(toText(create(zipRun({ rows: [fail], state: 'fail' }))), /Export a PDF/);
});

test('folder receipts are partial unless a rule failed and explain picker limitations', () => {
  const input = zipRun({
    metadata: {
      source: 'directory', rootName: 'Team', archiveSize: null,
      entries: [{ name: 'Report.pdf', size: 5, compressedSize: null, directory: false }],
    },
    sourceName: undefined, state: 'partial', checkedAt: undefined,
  });
  const receipt = create(input);

  assert.equal(receipt.state, 'partial');
  assert.equal(receipt.source.archiveSize, null);
  assert.equal(receipt.source.name, 'Team');
  assert.equal(receipt.source.sizeBasis, 'browser-reported');
  assert.match(receipt.limitations.join(' '), /empty.*folders/i);
  assert.deepEqual(receipt, create(input));
  assert.throws(() => create({ ...input, state: 'pass' }));
});

test('exports UTF-8 BOM CSV with quoting and spreadsheet formula protection', () => {
  const fail = {
    code: 'required-file', status: 'fail',
    title: '=1+1', detail: '  @danger,"quoted"\nnext', fix: '+cmd',
  };
  const base = zipRun({ rows: [
    fail,
    { code: 'content-integrity', status: 'unchecked', title: 'a=1', detail: '', fix: '' },
  ], state: 'fail' });
  const csv = toCsv(create(base));
  assert.equal(csv.charCodeAt(0), 0xFEFF);
  assert.match(csv, /"code","status","title","detail","fix","source_kind"/);
  assert.ok(csv.includes('"\'=1+1"'));
  assert.ok(csv.includes('"\'  @danger,""quoted""\nnext"'));
  assert.ok(csv.includes('"\'+cmd"'));
  assert.ok(csv.includes('"a=1"'));
  assert.ok(csv.includes('"zip","Team.zip","219","2","1","5"'));
  assert.equal(csv.slice(0, -2).split('\r\n').length, 3);
});

test('CSV button and bilingual labels are wired into the offline page', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const root = path.join(__dirname, '..');
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const app = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
  require('../ui-strings.js');
  assert.match(html, /id="receipt-csv"[^>]*data-copy="receiptCsv"/);
  assert.match(app, /element\('receipt-csv'\)\.addEventListener/);
  assert.match(app, /SubmitReceipt\.toCsv\(receipt\)/);
  assert.ok(globalThis.SubmitCopy['zh-CN'].receiptCsv);
  assert.ok(globalThis.SubmitCopy.en.receiptCsv);
});


test('Round 2: repairText lists non-pass items deterministically and toCsv bounds cells', () => {
  const fail = { code: 'required-file', status: 'fail', title: 'Missing report', detail: 'Need Report.pdf', fix: 'Add it' };
  const input = zipRun({ rows: [fail, {
    code: 'content-integrity', status: 'unchecked', title: 'Content', detail: 'Unchecked', fix: '',
  }], state: 'fail' });
  const receipt = create(input);
  const list = require('../receipt.js').repairText(receipt);
  assert.equal(list, require('../receipt.js').repairText(receipt));
  assert.match(list, /Repair checklist/);
  assert.match(list, /Missing report/);
  assert.match(list, /Add it/);
  const clean = create(zipRun());
  assert.match(require('../receipt.js').repairText(clean), /No failing items\./);
  const dirty = create(zipRun({ rows: [
    { code: 'extension', status: 'fail', title: 'x', detail: 'bad\x00\x01' + 'a'.repeat(33000), fix: '' },
    { code: 'content-integrity', status: 'unchecked', title: 'c', detail: '', fix: '' },
  ], state: 'fail' }));
  const csv = toCsv(dirty);
  assert.ok(!csv.includes('\x00') && !csv.includes('\x01'));
  assert.ok(csv.includes('[truncated]'));
});
