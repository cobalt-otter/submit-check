const assert = require('node:assert/strict');
const test = require('node:test');
const { crc32, deflateRawSync } = require('node:zlib');
const { readZip } = require('../zip.js');

function makeArchive(members, options = {}) {
  const localParts = [];
  const centralParts = [];
  let localOffset = 0;

  for (const member of members) {
    const name = Buffer.from(member.name);
    const localName = member.localName ? Buffer.from(member.localName) : name;
    const content = Buffer.from(member.content || '');
    const method = member.method ?? 0;
    const compressed = method === 8 ? deflateRawSync(content) : content;
    const flags = member.flags ?? 0;
    const localExtra = member.localExtra || Buffer.alloc(0);
    const centralExtra = member.centralExtra || Buffer.alloc(0);
    const version = method === 8 || flags & 8 || member.directory ? 20 : 10;
    const crc = crc32(content);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(version, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    if (!(flags & 8)) {
      local.writeUInt32LE(crc, 14);
      local.writeUInt32LE(compressed.length, 18);
      local.writeUInt32LE(content.length, 22);
    }
    local.writeUInt16LE(localName.length, 26);
    local.writeUInt16LE(localExtra.length, 28);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(0x031e, 4);
    central.writeUInt16LE(version, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(content.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(centralExtra.length, 30);
    central.writeUInt32LE(member.attributes ?? (member.directory ? 0x41ed0010 : 0x81a40020), 38);
    central.writeUInt32LE(localOffset, 42);

    const descriptor = Buffer.alloc(flags & 8 ? (member.signedDescriptor ? 16 : 12) : 0);
    if (descriptor.length > 0) {
      const start = descriptor.length - 12;
      if (start) descriptor.writeUInt32LE(0x08074b50, 0);
      descriptor.writeUInt32LE(crc, start);
      descriptor.writeUInt32LE(compressed.length, start + 4);
      descriptor.writeUInt32LE(content.length, start + 8);
    }

    localParts.push(local, localName, localExtra, compressed, descriptor);
    centralParts.push(Buffer.concat([central, name, centralExtra]));
    localOffset += local.length + localName.length + localExtra.length + compressed.length + descriptor.length;
  }

  if (options.reverseDirectory) centralParts.reverse();
  const central = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  const comment = Buffer.from(options.comment || '');
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(members.length, 8);
  end.writeUInt16LE(members.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(localOffset, 16);
  end.writeUInt16LE(comment.length, 20);

  return { bytes: Buffer.concat([...localParts, central, end, comment]), centralOffset: localOffset };
}

function archive(members, options) {
  return new Blob([makeArchive(members, options).bytes]);
}

test('reports declared folder and stored file metadata without relabeling names', async () => {
  const result = await readZip(archive([
    { name: 'Team/', directory: true },
    { name: 'Team/Report.PDF', content: 'draft' },
  ]));

  assert.deepEqual(result, {
    entries: [
      { name: 'Team/', size: 0, compressedSize: 0, directory: true },
      { name: 'Team/Report.PDF', size: 5, compressedSize: 5, directory: false },
    ],
    archiveSize: 219,
  });
});

test('rejects a file without a ZIP end record', async () => {
  await assert.rejects(readZip(new Blob(['ordinary text'])), /ZIP/);
});

test('rejects a central name that differs from the stored local name', async () => {
  await assert.rejects(readZip(archive([{ name: 'Report.pdf', localName: 'Folder.txt' }])), /名称.*不一致/);
});

function changeArchive(members, change) {
  const { bytes, centralOffset } = makeArchive(members);
  change(bytes, centralOffset, bytes.length - 22);
  return new Blob([bytes]);
}

test('reads metadata for both forms of 32-bit data descriptor', async () => {
  const result = await readZip(archive([
    { name: '签名.txt', content: 'abc', method: 8, flags: 0x0808, signedDescriptor: true },
    { name: 'unsigned.txt', content: 'abc', method: 8, flags: 8 },
  ], { reverseDirectory: true }));

  assert.deepEqual(result.entries, [
    { name: 'unsigned.txt', size: 3, compressedSize: 5, directory: false },
    { name: '签名.txt', size: 3, compressedSize: 5, directory: false },
  ]);
});

test('the parser reads no bytes from a valid member payload', async () => {
  const { bytes, centralOffset } = makeArchive([{ name: 'report.pdf', content: Buffer.alloc(1024 * 1024, 0x61) }]);
  class MetadataOnlyBlob extends Blob {
    slice(start, end) {
      assert.ok(end <= 40 || start >= centralOffset, 'reader requested member payload bytes');
      return super.slice(start, end);
    }
  }

  const result = await readZip(new MetadataOnlyBlob([bytes]));
  assert.equal(result.entries[0].size, 1048576);
});

test('rejects local sizes that disagree with the central metadata', async () => {
  const zip = changeArchive([{ name: 'report.pdf', content: '123' }], (bytes) => {
    bytes.writeUInt32LE(2, 18);
  });

  await assert.rejects(readZip(zip), /文件头.*不一致/);
});

test('rejects declared stored data that overlaps the next record', async () => {
  const zip = changeArchive([{ name: 'report.pdf', content: '123' }], (bytes, centralOffset) => {
    for (const position of [18, 22, centralOffset + 20, centralOffset + 24]) {
      bytes.writeUInt32LE(4, position);
    }
  });

  await assert.rejects(readZip(zip), /范围|重叠/);
});

test('rejects unexplained bytes after a local record', async () => {
  const zip = changeArchive([{ name: 'report.pdf', content: '123' }], (bytes, centralOffset) => {
    for (const position of [18, 22, centralOffset + 20, centralOffset + 24]) {
      bytes.writeUInt32LE(2, position);
    }
  });

  await assert.rejects(readZip(zip), /边界|多余/);
});

test('rejects a signed descriptor that disagrees with its central record', async () => {
  const zip = changeArchive([
    { name: 'report.pdf', content: 'abc', method: 8, flags: 8, signedDescriptor: true },
  ], (bytes, centralOffset) => {
    bytes.writeUInt32LE(4, centralOffset - 4);
  });

  await assert.rejects(readZip(zip), /描述符.*不一致/);
});

test('rejects spanned, ZIP64, encrypted and unsupported compression formats', async () => {
  const members = [{ name: 'report.pdf', content: 'abc' }];
  const spanned = changeArchive(members, (bytes, centralOffset, endOffset) => {
    bytes.writeUInt16LE(1, endOffset + 4);
  });
  const zip64 = changeArchive(members, (bytes, centralOffset) => {
    bytes.writeUInt32LE(0xffffffff, centralOffset + 24);
  });
  await assert.rejects(readZip(spanned), /分卷/);
  await assert.rejects(readZip(zip64), /ZIP64/);
  await assert.rejects(readZip(archive([{ ...members[0], flags: 1 }])), /加密/);
  await assert.rejects(readZip(archive([{ ...members[0], method: 12 }])), /压缩方法/);
});

test('rejects a ZIP archive comment with a specific explanation', async () => {
  await assert.rejects(readZip(archive([], { comment: 'annotation' })), /归档注释/);
});

test('accepts 1000 entries and rejects 1001', async () => {
  const members = Array.from({ length: 1001 }, (unused, index) => ({ name: 'report-' + index + '.pdf' }));
  const valid = await readZip(archive(members.slice(1)));

  assert.equal(valid.entries.length, 1000);
  await assert.rejects(readZip(archive(members)), /1000/);
});

test('rejects an archive over 128 MiB before reading it', async () => {
  const block = new Blob([Buffer.alloc(1024 * 1024)]);
  const huge = new Blob([...Array(128).fill(block), 'a']);
  await assert.rejects(readZip(huge), /128 MiB/);
});

test('rejects a central directory bigger than 4 MiB', async () => {
  const centralSize = 4 * 1024 * 1024 + 1;
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt32LE(centralSize, 12);
  const zip = new Blob([Buffer.alloc(centralSize), end]);

  await assert.rejects(readZip(zip), /4 MiB/);
});

test('accepts the known local uncompressed size from streaming Info-ZIP', async () => {
  const zip = changeArchive([
    { name: 'report.pdf', content: 'abc', method: 8, flags: 8, signedDescriptor: true },
  ], (bytes) => {
    bytes.writeUInt32LE(3, 22);
  });

  assert.equal((await readZip(zip)).entries[0].size, 3);
  const inconsistentZip = changeArchive([
    { name: 'report.pdf', content: 'abc', method: 8, flags: 8, signedDescriptor: true },
  ], (bytes) => {
    bytes.writeUInt32LE(4, 22);
  });
  await assert.rejects(readZip(inconsistentZip), /文件头.*不一致/);
});

test('stops reading metadata when the current file selection is cancelled', async () => {
  const controller = new AbortController();
  const { bytes } = makeArchive([{ name: 'report.pdf' }, { name: 'slides.pdf' }]);
  let reads = 0;
  class CancelledBlob extends Blob {
    slice(start, end) {
      reads += 1;
      controller.abort();
      return super.slice(start, end);
    }
  }

  await assert.rejects(readZip(new CancelledBlob([bytes]), controller.signal), { name: 'AbortError' });
  assert.equal(reads, 1);
});

test('rejects names whose path is unsafe or ambiguous', async () => {
  for (const name of ['../report.pdf', '/report.pdf', 'C:/report.pdf', 'Team\\report.pdf',
    'Team//report.pdf', 'Team./report.pdf', 'report.pdf ', 'AUX.pdf', 'report\n.pdf', '\u202ereport.pdf']) {
    await assert.rejects(readZip(archive([{ name, flags: 0x0800 }])), /路径/, name);
  }
});

test('rejects duplicate records and directory aliases at any level', async () => {
  for (const names of [
    ['report.pdf', 'report.pdf'],
    ['Report.pdf', 'report.pdf'],
    ['Team', 'Team/report.pdf'],
    ['Team/report.pdf', 'team/slides.pdf'],
    ['caf\u00e9/report.pdf', 'cafe\u0301/slides.pdf'],
  ]) {
    await assert.rejects(readZip(archive(names.map((name) => ({ name, flags: 0x0800 })))), /路径.*冲突/, names.join(' + '));
  }
});

test('accepts an explicit directory after a file created the same implicit directory', async () => {
  const result = await readZip(archive([{ name: 'Team/report.pdf' }, { name: 'Team/', directory: true }]));

  assert.deepEqual(result.entries.map((entry) => entry.name), ['Team/report.pdf', 'Team/']);
});

test('rejects a directory flag on a bare path and Unix links', async () => {
  await assert.rejects(readZip(archive([{ name: 'Folder', attributes: 0x41ed0010 }])), /目录.*不一致/);
  await assert.rejects(readZip(archive([{ name: 'link.pdf', attributes: 0xa1ff0000 }])), /链接/);
});

test('rejects oversized archive names and overly deep paths', async () => {
  await assert.rejects(readZip(archive([{ name: 'a'.repeat(1025) }])), /名称.*1024/);
  await assert.rejects(readZip(archive([{ name: 'a/'.repeat(64) + 'report.pdf' }])), /路径.*64/);
});

test('rejects unmarked non-ASCII bytes and malformed UTF-8 in file names', async () => {
  await assert.rejects(readZip(archive([{ name: '报告.pdf' }])), /没有标记为 UTF-8/);
  await assert.rejects(readZip(archive([{ name: Uint8Array.of(0xc0, 0x80), flags: 0x0800 }])), /无效的 UTF-8/);
});

function extraField(id, data) {
  const header = Buffer.alloc(4);
  header.writeUInt16LE(id, 0);
  header.writeUInt16LE(data.length, 2);
  return Buffer.concat([header, data]);
}

test('accepts common Info-ZIP time and owner extras without changing the name', async () => {
  const localTime = extraField(0x5455, Uint8Array.of(3, 1, 2, 3, 4, 5, 6, 7, 8));
  const centralTime = extraField(0x5455, Uint8Array.of(3, 1, 2, 3, 4));
  const owner = extraField(0x7875, Uint8Array.of(1, 2, 123, 0, 1, 100));
  const result = await readZip(archive([{
    name: 'cafe\u0301.pdf',
    flags: 0x0800,
    localExtra: Buffer.concat([localTime, owner]),
    centralExtra: Buffer.concat([centralTime, owner]),
  }]));

  assert.equal(result.entries[0].name, 'cafe\u0301.pdf');
});

test('rejects unsupported extra fields in either header', async () => {
  const alternateName = extraField(0x7075, Uint8Array.of(1, 0, 0, 0, 0, 65));
  await assert.rejects(readZip(archive([{ name: 'Report.pdf', centralExtra: alternateName }])), /额外的.*名称/);
  await assert.rejects(readZip(archive([{ name: 'Report.pdf', localExtra: alternateName }])), /额外的.*名称/);
  const zip64 = extraField(0x0001, Buffer.alloc(16));
  await assert.rejects(readZip(archive([{ name: 'Report.pdf', localExtra: zip64 }])), /ZIP64/);
});

test('rejects oversized, truncated and repeated extra fields', async () => {
  const time = extraField(0x5455, Uint8Array.of(1, 1, 2, 3, 4));
  await assert.rejects(readZip(archive([{ name: 'Report.pdf', localExtra: Buffer.alloc(4097) }])), /扩展.*4096/);
  await assert.rejects(readZip(archive([{ name: 'Report.pdf', localExtra: time.subarray(0, -1) }])), /扩展.*损坏/);
  await assert.rejects(readZip(archive([{ name: 'Report.pdf', centralExtra: Buffer.concat([time, time]) }])),
    /扩展.*重复/);
});

test('reports monotonic entry progress for a large archive', async () => {
  const members = Array.from({ length: 205 }, (unused, index) => ({ name: 'report-' + index + '.pdf' }));
  const progress = [];
  const result = await readZip(archive(members), undefined, (value) => progress.push(value));

  assert.equal(result.entries.length, 205);
  assert.deepEqual(progress[0], { done: 0, total: 205 });
  assert.deepEqual(progress.at(-1), { done: 205, total: 205 });
  assert.ok(progress.length > 2, 'progress should include intermediate updates');
  assert.ok(progress.every(({ done, total }, index) =>
    total === 205 && (!index || done > progress[index - 1].done)));
});

test('reports a completed progress event for a structurally valid empty ZIP', async () => {
  const progress = [];

  await readZip(archive([]), undefined, (value) => progress.push(value));

  assert.deepEqual(progress, [{ done: 0, total: 0 }]);
});

test('yields so browser tasks can cancel a large ZIP check', async () => {
  const controller = new AbortController();
  const members = Array.from({ length: 205 }, (unused, index) => ({ name: 'report-' + index + '.pdf' }));
  const progress = [];
  const pending = readZip(archive(members), controller.signal, (value) => {
    progress.push(value);
    if (value.done === 0) setTimeout(() => controller.abort(), 0);
  }, 'en');

  await assert.rejects(pending, { name: 'AbortError', message: /cancelled/i });
  assert.ok(progress.at(-1).done < 205);
});

test('explains invalid and unsupported ZIPs in English when requested', async () => {
  await assert.rejects(readZip(new Blob(['ordinary text']), undefined, undefined, 'en'), /ZIP end record/);
  await assert.rejects(readZip(archive([{ name: 'report.pdf', flags: 1 }]), undefined, undefined, 'en'), /encrypted ZIP/i);
  const unreadable = { size: 22, slice() { throw new Error('private disk path'); } };
  await assert.rejects(readZip(unreadable, undefined, undefined, 'en'), /could not read the ZIP/i);
});
