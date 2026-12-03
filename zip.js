(function () {
  'use strict';

  const LIMITS = Object.freeze({
    maxArchiveBytes: 128 * 1024 * 1024,
    maxEntries: 1000,
    maxCentralDirectoryBytes: 4 * 1024 * 1024,
    maxNameBytes: 1024,
    maxExtraFieldBytes: 4096,
    maxPathDepth: 64,
  });

  const END_SIGNATURE = 0x06054b50;
  const CENTRAL_SIGNATURE = 0x02014b50;
  const LOCAL_SIGNATURE = 0x04034b50;
  const DESCRIPTOR_SIGNATURE = 0x08074b50;
  const END_LENGTH = 22;
  const CENTRAL_LENGTH = 46;
  const LOCAL_LENGTH = 30;
  const UTF8_FLAG = 0x0800;
  const DESCRIPTOR_FLAG = 0x0008;
  const ENCRYPTION_FLAGS = 0x2041;
  const ZIP64_WORD = 0xffff;
  const ZIP64_DWORD = 0xffffffff;
  const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  const INVALID_PATH_CHARACTER = /[\\:<>|?*"\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
  const WINDOWS_DEVICE_NAME = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]|conin\$|conout\$)$/iu;
  const ATTRIBUTE_SYSTEMS = [0, 3, 10, 14, 19]; // DOS, Unix, NTFS, VFAT, macOS

  function word(view, offset) {
    return view.getUint16(offset, true);
  }

  function dword(view, offset) {
    return view.getUint32(offset, true);
  }

  function checkAbort(signal) {
    if (signal?.aborted) {
      throw new DOMException('ZIP 检查已取消。', 'AbortError');
    }
  }

  async function readBytes(file, from, to, signal) {
    checkAbort(signal);
    let bytes;
    try {
      bytes = new Uint8Array(await file.slice(from, to).arrayBuffer());
    } catch {
      checkAbort(signal);
      throw new Error('无法读取 ZIP 文件。请重新选择文件。');
    }
    checkAbort(signal);
    if (bytes.length !== to - from) {
      throw new Error('ZIP 文件在读取时被截断。');
    }
    return bytes;
  }

  function decodeName(bytes, flags) {
    if (!(flags & UTF8_FLAG) && bytes.some((byte) => byte > 127)) {
      throw new Error('ZIP 条目的文件名没有标记为 UTF-8，无法确认编码。');
    }
    try {
      return utf8.decode(bytes);
    } catch {
      throw new Error('ZIP 条目的文件名包含无效的 UTF-8。');
    }
  }

  function registerPath(root, name, directory) {
    const path = directory ? name.slice(0, -1) : name;
    const segments = path.split('/');
    if (segments.length > LIMITS.maxPathDepth) {
      throw new Error('ZIP 条目的路径超过 64 层。');
    }
    if (INVALID_PATH_CHARACTER.test(path) || segments.some((segment) =>
      !segment || segment.endsWith('.') || segment.endsWith(' ')
      || WINDOWS_DEVICE_NAME.test(segment.split('.')[0].trimEnd()))) {
      throw new Error('ZIP 条目的路径不安全。请在原文件中修正名称后重新压缩。');
    }

    // Compare names for collisions across common filesystems. Keep original bytes for display.
    let children = root;
    for (const [index, segment] of segments.entries()) {
      const last = index === segments.length - 1;
      const isDirectory = !last || directory;
      const key = segment.toLowerCase().toUpperCase().normalize('NFC');
      const existing = children.get(key);
      if (existing) {
        if (existing.name !== segment || !existing.children || !isDirectory || (last && existing.explicit)) {
          throw new Error('ZIP 条目的路径重复或冲突。请修正名称后重新压缩。');
        }
        if (last) existing.explicit = true;
        children = existing.children;
      } else {
        const descendants = isDirectory ? new Map() : null;
        children.set(key, { name: segment, explicit: last, children: descendants });
        children = descendants;
      }
    }
  }

  function checkEntryType(system, attributes, directory) {
    if (!ATTRIBUTE_SYSTEMS.includes(system)) {
      throw new Error('ZIP 条目使用了无法确认文件类型的系统属性格式。');
    }
    const mode = attributes >>> 28;
    const windowsDirectory = (attributes & 0x10) !== 0;
    // Reject volume labels, device entries, reparse points and Unix special files.
    if ((attributes & 0x0448) || (mode !== 0 && mode !== 4 && mode !== 8)) {
      throw new Error('ZIP 含链接或其他不支持的特殊条目。');
    }
    if (((windowsDirectory || mode === 4) && !directory) || (mode === 8 && directory)) {
      throw new Error('ZIP 条目的目录标记与路径不一致。');
    }
  }

  function validExtraData(id, data, central) {
    switch (id) {
      case 0x000a: { // NTFS timestamps
        if (data.length !== 32) return false;
        const view = new DataView(data.buffer, data.byteOffset, data.length);
        return dword(view, 0) === 0 && word(view, 4) === 1 && word(view, 6) === 24;
      }
      case 0x5455: { // Extended timestamps
        const flags = data[0];
        if (!data.length || (flags & ~7)) return false;
        const timestamps = (flags & 1) + ((flags >>> 1) & 1) + ((flags >>> 2) & 1);
        return data.length === 1 + 4 * timestamps || (central && data.length === 1 + 4 * (flags & 1));
      }
      case 0x5855: // Original Info-ZIP Unix timestamps and optional owner
        return data.length === 8 || (!central && data.length === 12);
      case 0x7855: // Older Info-ZIP Unix owner
        return data.length === (central ? 0 : 4);
      case 0x7875: { // Info-ZIP Unix owner with variable-width IDs
        const groupLengthOffset = 2 + data[1];
        const groupLength = data[groupLengthOffset];
        return data[0] === 1 && data[1] > 0 && groupLength > 0
          && groupLengthOffset + 1 + groupLength === data.length;
      }
      case 0x0001:
        throw new Error('此版本无法检查 ZIP64。');
      case 0x7075:
      case 0x554e:
        throw new Error('ZIP 扩展字段提供了额外的名称。请使用直接标记为 UTF-8 的条目名称。');
      default:
        throw new Error('ZIP 含不支持的扩展字段。');
    }
  }

  function checkExtraFields(bytes, start, end, central) {
    if (start === end) return;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const seen = new Set();
    let offset = start;
    while (offset < end) {
      if (offset + 4 > end) {
        throw new Error('ZIP 扩展字段损坏。');
      }
      const id = word(view, offset);
      const dataStart = offset + 4;
      const next = dataStart + word(view, offset + 2);
      if (seen.has(id)) {
        throw new Error('ZIP 扩展字段重复。');
      }
      if (next > end || !validExtraData(id, bytes.subarray(dataStart, next), central)) {
        throw new Error('ZIP 扩展字段损坏。');
      }
      seen.add(id);
      offset = next;
    }
  }

  function checkFormat(version, flags, method) {
    if (flags & ENCRYPTION_FLAGS) {
      throw new Error('此版本无法检查加密的 ZIP。');
    }
    if (method !== 0 && method !== 8) {
      throw new Error('ZIP 使用了不支持的压缩方法。请选择标准存储或 Deflate。');
    }
    if (version === 45) {
      throw new Error('此版本无法检查 ZIP64。');
    }
    if (version !== 10 && version !== 20) {
      throw new Error('ZIP 条目需要不受支持的解压版本。');
    }
    const allowedFlags = UTF8_FLAG | DESCRIPTOR_FLAG | (method === 8 ? 0x0006 : 0);
    if ((flags & ~allowedFlags) !== 0) {
      throw new Error('ZIP 条目使用了不支持的功能标志。');
    }
  }

  function readCentralDirectory(bytes, count) {
    const view = new DataView(bytes.buffer);
    const records = [];
    const paths = new Map();
    let offset = 0;

    for (let index = 0; index < count; index += 1) {
      if (offset + CENTRAL_LENGTH > bytes.length || dword(view, offset) !== CENTRAL_SIGNATURE) {
        throw new Error('ZIP 中央目录记录损坏。');
      }
      const nameLength = word(view, offset + 28);
      const extraLength = word(view, offset + 30);
      const commentLength = word(view, offset + 32);
      const nameStart = offset + CENTRAL_LENGTH;
      const nameEnd = nameStart + nameLength;
      const next = nameEnd + extraLength + commentLength;
      if (!nameLength || next > bytes.length) {
        throw new Error('ZIP 中央目录的条目长度无效。');
      }
      if (nameLength > LIMITS.maxNameBytes) {
        throw new Error('ZIP 条目名称超过 1024 字节。');
      }
      if (extraLength > LIMITS.maxExtraFieldBytes) {
        throw new Error('ZIP 条目的扩展字段超过 4096 字节。');
      }
      const version = word(view, offset + 6);
      const flags = word(view, offset + 8);
      const method = word(view, offset + 10);
      const crc = dword(view, offset + 16);
      const compressedSize = dword(view, offset + 20);
      const size = dword(view, offset + 24);
      const disk = word(view, offset + 34);
      const localOffset = dword(view, offset + 42);
      if (disk === ZIP64_WORD || [compressedSize, size, localOffset].includes(ZIP64_DWORD)) {
        throw new Error('此版本无法检查 ZIP64。');
      }
      if (disk !== 0) {
        throw new Error('此版本无法检查分卷 ZIP。');
      }
      checkFormat(version, flags, method);

      const originalName = bytes.subarray(nameStart, nameEnd);
      const name = decodeName(originalName, flags);
      const directory = name.endsWith('/');
      if (word(view, offset + 36) & ~1) {
        throw new Error('ZIP 条目使用了不支持的内部记录属性。');
      }
      checkEntryType(bytes[offset + 5], dword(view, offset + 38), directory);
      checkExtraFields(bytes, nameEnd, nameEnd + extraLength, true);
      registerPath(paths, name, directory);
      if ((method === 0 && compressedSize !== size) || (size > 0 && compressedSize === 0)
          || (size === 0 && crc !== 0) || (directory && size !== 0)) {
        throw new Error('ZIP 条目的声明大小或 CRC 元数据无效。');
      }
      records.push({
        originalName,
        localOffset,
        version,
        flags,
        method,
        timestamp: dword(view, offset + 12),
        crc,
        entry: { name, size, compressedSize, directory },
      });
      offset = next;
    }
    if (offset !== bytes.length) {
      throw new Error('ZIP 中央目录包含额外的记录。');
    }
    return records;
  }

  function sameMetadata(view, offset, record, allowZero = false) {
    const expected = [record.crc, record.entry.compressedSize, record.entry.size];
    return expected.every((value, index) => {
      const actual = dword(view, offset + index * 4);
      return actual === value || (allowZero && actual === 0);
    });
  }

  async function checkDescriptor(file, start, end, record, signal) {
    const length = end - start;
    if (length !== 12 && length !== 16) {
      throw new Error('ZIP 数据描述符的范围无效。');
    }
    const descriptor = new DataView((await readBytes(file, start, end, signal)).buffer);
    const signed = length === 16;
    if ((signed && dword(descriptor, 0) !== DESCRIPTOR_SIGNATURE)
        || !sameMetadata(descriptor, signed ? 4 : 0, record)) {
      throw new Error('ZIP 数据描述符与中央目录不一致。');
    }
  }

  async function checkLocalRecord(file, record, boundary, signal) {
    const { originalName, localOffset, version, flags, method, timestamp, entry } = record;
    const headerEnd = localOffset + LOCAL_LENGTH;
    if (headerEnd > boundary) {
      throw new Error('ZIP 本地文件头的位置无效或发生重叠。');
    }
    const header = new DataView((await readBytes(file, localOffset, headerEnd, signal)).buffer);
    if (dword(header, 0) !== LOCAL_SIGNATURE) {
      throw new Error('ZIP 本地文件头损坏。');
    }
    const hasDescriptor = (flags & DESCRIPTOR_FLAG) !== 0;
    if (word(header, 4) !== version || word(header, 6) !== flags || word(header, 8) !== method
        || dword(header, 10) !== timestamp || !sameMetadata(header, 14, record, hasDescriptor)) {
      throw new Error('ZIP 本地文件头与中央目录的元数据不一致。');
    }

    const nameLength = word(header, 26);
    const extraLength = word(header, 28);
    if (nameLength !== originalName.length) {
      throw new Error('ZIP 本地文件头与中央目录的名称长度不一致。');
    }
    if (extraLength > LIMITS.maxExtraFieldBytes) {
      throw new Error('ZIP 条目的扩展字段超过 4096 字节。');
    }
    const dataStart = headerEnd + nameLength + extraLength;
    const dataEnd = dataStart + entry.compressedSize;
    if (dataEnd > boundary) {
      throw new Error('ZIP 条目声明的数据超出范围或与其他记录重叠。');
    }

    // Use the directory metadata to skip member data without reading it.
    const metadata = await readBytes(file, headerEnd, dataStart, signal);
    const name = metadata.subarray(0, nameLength);
    if (!name.every((byte, index) => byte === originalName[index])) {
      throw new Error('ZIP 本地文件头与中央目录的名称不一致。');
    }
    checkExtraFields(metadata, nameLength, metadata.length, false);
    if (hasDescriptor) {
      await checkDescriptor(file, dataEnd, boundary, record, signal);
    } else if (dataEnd !== boundary) {
      throw new Error('ZIP 本地记录边界包含多余数据。');
    }
  }

  async function readZip(file, signal) {
    checkAbort(signal);
    if (!Number.isSafeInteger(file?.size) || file.size < END_LENGTH || typeof file.slice !== 'function') {
      throw new Error('文件缺少有效的 ZIP 结束记录。');
    }
    if (file.size > LIMITS.maxArchiveBytes) {
      throw new Error('ZIP 文件超过 128 MiB 的安全上限。');
    }
    const endOffset = file.size - END_LENGTH;
    // Restrict the format to a comment-free end record so tail scanning never reads payload.
    const end = new DataView((await readBytes(file, endOffset, file.size, signal)).buffer);
    if (dword(end, 0) !== END_SIGNATURE || word(end, 20) !== 0) {
      throw new Error('ZIP 结束记录无效。请重新压缩为不带归档注释或尾部额外数据的标准 ZIP。');
    }
    const disk = word(end, 4);
    const directoryDisk = word(end, 6);
    const diskCount = word(end, 8);
    const count = word(end, 10);
    const directorySize = dword(end, 12);
    const directoryOffset = dword(end, 16);
    if ([disk, directoryDisk, diskCount, count].includes(ZIP64_WORD)
        || [directorySize, directoryOffset].includes(ZIP64_DWORD)) {
      throw new Error('此版本无法检查 ZIP64。');
    }
    if (disk !== 0 || directoryDisk !== 0 || diskCount !== count) {
      throw new Error('此版本无法检查分卷 ZIP。');
    }
    if (count > LIMITS.maxEntries) {
      throw new Error('ZIP 超过 1000 个条目的安全上限。');
    }
    if (directorySize > LIMITS.maxCentralDirectoryBytes) {
      throw new Error('ZIP 中央目录超过 4 MiB 的安全上限。');
    }
    if (directoryOffset + directorySize !== endOffset || count * CENTRAL_LENGTH > directorySize) {
      throw new Error('ZIP 中央目录的范围或条目数量无效。');
    }

    const directory = await readBytes(file, directoryOffset, endOffset, signal);
    const records = readCentralDirectory(directory, count);
    const ordered = [...records].sort((first, second) => first.localOffset - second.localOffset);
    if ((ordered[0]?.localOffset ?? directoryOffset) !== 0
        || (ordered[ordered.length - 1]?.localOffset ?? 0) > directoryOffset) {
      throw new Error('ZIP 本地记录范围无效，可能含有额外的前置数据。');
    }

    for (let index = 0; index < ordered.length; index += 1) {
      const next = ordered[index + 1]?.localOffset ?? directoryOffset;
      await checkLocalRecord(file, ordered[index], next, signal);
    }
    return { entries: records.map((record) => record.entry), archiveSize: file.size };
  }

  const api = Object.freeze({ readZip, LIMITS });
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    globalThis.SubmitZip = api;
  }
})();
