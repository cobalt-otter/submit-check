const assert = require('node:assert/strict');
const test = require('node:test');

const readDirectory = (...args) => require('../files.js').readDirectory(...args);

class PickedFile extends File {
  constructor(path, content = '', name = path.split('/').at(-1)) {
    super([content], name);
    this.relativePath = path;
  }

  get webkitRelativePath() {
    return this.relativePath;
  }

  arrayBuffer() { assert.fail('read a file body'); }
  slice() { assert.fail('sliced a file body'); }
  stream() { assert.fail('streamed a file body'); }
  text() { assert.fail('read a file body as text'); }
}

test('opens selected folder contents using browser-reported sizes only', async () => {
  const result = await readDirectory({
    0: new PickedFile('Team/Report.pdf', '12345'),
    1: new PickedFile('Team/images/设计.png'),
    length: 2,
  });

  assert.deepEqual(result, {
    source: 'directory',
    rootName: 'Team',
    archiveSize: null,
    entries: [
      { name: 'Report.pdf', size: 5, directory: false, compressedSize: null },
      { name: 'images/设计.png', size: 0, directory: false, compressedSize: null },
    ],
  });
});

test('rejects empty folder selections with an explanation of picker scope', async () => {
  await assert.rejects(readDirectory([], undefined, undefined, 'en'), /empty.*folder|folder.*empty/i);
});

test('rejects ordinary files dragged into folder mode when a relative path is unavailable', async () => {
  await assert.rejects(readDirectory([new File(['pdf'], 'report.pdf')], undefined, undefined, 'en'),
    /relative path.*folder picker/i);
});

test('rejects inconsistent selected roots or mismatched paths', async () => {
  await assert.rejects(readDirectory([new PickedFile('Team/report.pdf'), new PickedFile('Other/slides.pdf')],
    undefined, undefined, 'en'), /different.*folder/i);
  await assert.rejects(readDirectory([new PickedFile('Team/report.pdf', '', 'slides.pdf')],
    undefined, undefined, 'en'), /name.*path/i);
});

test('rejects unsafe folder and file names without rewriting them', async () => {
  for (const path of ['Team/../report.pdf', '/Team/report.pdf', 'AUX/report.pdf',
    'Team/report.pdf ', 'Team\\nested/report.pdf', 'Team/./report.pdf', 'Team//report.pdf']) {
    await assert.rejects(readDirectory([new PickedFile(path)], undefined, undefined, 'en'), /unsafe.*path/i, path);
  }
});

test('rejects duplicate, case-folded and file-directory path collisions', async () => {
  for (const paths of [
    ['Team/report.pdf', 'Team/report.pdf'],
    ['Team/a/Report.pdf', 'Team/A/slides.pdf'],
    ['Team/report.pdf', 'Team/report.pdf/slides.pdf'],
    ['Team/café/report.pdf', 'Team/cafe\u0301/slides.pdf'],
  ]) {
    await assert.rejects(readDirectory(paths.map((path) => new PickedFile(path)), undefined, undefined, 'en'),
      /duplicate|conflict/i, paths.join(' + '));
  }
});

test('enforces the count limit before examining any directory item', async () => {
  const oversized = { length: 1001, get 0() { assert.fail('read an item beyond the count check'); } };

  await assert.rejects(readDirectory(oversized), /1000/);
});

test('rejects oversized UTF-8 relative path bytes and excessive depth', async () => {
  await assert.rejects(readDirectory([new PickedFile('Team/' + '中'.repeat(350))]), /1024/);
  await assert.rejects(readDirectory([new PickedFile('Team/' + 'a/'.repeat(64) + 'file.txt')]), /64/);
});

test('rejects an unavailable or unrepresentable reported size', async () => {
  for (const size of [undefined, NaN, -1, Number.MAX_SAFE_INTEGER + 1]) {
    const unreadable = { name: 'report.pdf', size, webkitRelativePath: 'Team/report.pdf' };
    await assert.rejects(readDirectory([unreadable], undefined, undefined, 'en'), /size/i);
  }
});

test('rejects a total size that cannot be represented exactly', async () => {
  const files = [
    { name: 'one.pdf', size: Number.MAX_SAFE_INTEGER, webkitRelativePath: 'Team/one.pdf' },
    new PickedFile('Team/two.pdf', '1'),
  ];

  await assert.rejects(readDirectory(files, undefined, undefined, 'en'), /total.*size/i);
});

test('reports grouped directory progress and yields to cancellation', async () => {
  const files = Array.from({ length: 205 }, (unused, index) => new PickedFile('Team/report-' + index + '.pdf'));
  const progress = [];
  await readDirectory(files, undefined, (value) => progress.push(value));

  assert.deepEqual(progress[0], { done: 0, total: 205 });
  assert.deepEqual(progress.at(-1), { done: 205, total: 205 });
  assert.ok(progress.length > 2);
  assert.ok(progress.every(({ done, total }, index) =>
    total === 205 && (!index || done > progress[index - 1].done)));

  const controller = new AbortController();
  await assert.rejects(readDirectory(files, controller.signal, ({ done }) => {
    if (done === 0) setTimeout(() => controller.abort(), 0);
  }, 'en'), { name: 'AbortError', message: /cancelled/i });
});
