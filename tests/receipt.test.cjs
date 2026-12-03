const assert = require('node:assert/strict');
const test = require('node:test');

const create = (...args) => require('../receipt.js').create(...args);
const toText = (...args) => require('../receipt.js').toText(...args);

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
