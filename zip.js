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

  const PROGRESS_INTERVAL = 64;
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
  const INVALID_PATH_CHARACTER = /[\\:<>|"\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
  const PATH_WILDCARD = /[?*]/u;
  const WINDOWS_DEVICE_NAME = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]|conin\$|conout\$)$/iu;
  const ATTRIBUTE_SYSTEMS = [0, 3, 10, 14, 19]; // DOS, Unix, NTFS, VFAT, macOS

  const MESSAGES = {
    cancelled: ["ZIP 检查已取消。",
      "The ZIP check was cancelled."],
    unreadable: ["无法读取 ZIP 文件。请重新选择文件。",
      "Could not read the ZIP file. Select it again."],
    truncated: ["ZIP 文件在读取时被截断。",
      "The ZIP file ended unexpectedly. Select or rebuild the archive."],
    unmarkedName: ["ZIP 条目的文件名没有标记为 UTF-8，无法确认编码。",
      "A non-ASCII ZIP name lacks the UTF-8 flag. Recreate the ZIP with UTF-8 names."],
    invalidUtf8: ["ZIP 条目的文件名包含无效的 UTF-8。",
      "A ZIP name contains invalid UTF-8. Recreate the ZIP with UTF-8 names."],
    pathDepth: ["ZIP 条目的路径超过 64 层。",
      "A ZIP path exceeds 64 levels. Use fewer nested folders."],
    unsafePath: ["ZIP 条目的路径不安全。请在原文件中修正名称后重新压缩。",
      "The ZIP contains an unsafe path. Correct the original name and rebuild the ZIP."],
    pathCollision: ["ZIP 条目的路径重复或冲突。请修正名称后重新压缩。",
      "The ZIP contains duplicate or conflicting paths. Correct the names and rebuild the ZIP."],
    attributeSystem: ["ZIP 条目使用了无法确认文件类型的系统属性格式。",
      "The ZIP records file types with unsupported system attributes. Rebuild it with a standard ZIP tool."],
    specialEntry: ["ZIP 含链接或其他不支持的特殊条目。",
      "The ZIP contains a link or another unsupported special entry. Use ordinary files and folders."],
    directoryMarker: ["ZIP 条目的目录标记与路径不一致。",
      "A ZIP directory marker disagrees with its path. Rebuild the ZIP."],
    zip64: ["此版本无法检查 ZIP64。",
      "ZIP64 is unsupported. Create a standard 32-bit ZIP."],
    alternateName: ["ZIP 扩展字段提供了额外的名称。请使用直接标记为 UTF-8 的条目名称。",
      "A ZIP extra field provides an alternate name. Rebuild the ZIP with names explicitly marked UTF-8."],
    unsupportedExtra: ["ZIP 含不支持的扩展字段。",
      "The ZIP contains an unsupported extra field. Recreate the archive with standard options."],
    damagedExtra: ["ZIP 扩展字段损坏。",
      "A ZIP extra field is damaged. Rebuild the ZIP."],
    duplicateExtra: ["ZIP 扩展字段重复。",
      "A ZIP extra field is repeated. Rebuild the ZIP."],
    encrypted: ["此版本无法检查加密的 ZIP。",
      "This is an encrypted ZIP. Select an unencrypted archive."],
    compression: ["ZIP 使用了不支持的压缩方法。请选择标准存储或 Deflate。",
      "The ZIP uses an unsupported compression method. Choose Store or Deflate."],
    unsupportedVersion: ["ZIP 条目需要不受支持的解压版本。",
      "A ZIP entry requires an unsupported version. Rebuild it with standard Store or Deflate."],
    unsupportedFlags: ["ZIP 条目使用了不支持的功能标志。",
      "A ZIP entry uses unsupported feature flags. Rebuild it with standard options."],
    damagedCentral: ["ZIP 中央目录记录损坏。",
      "A ZIP central directory record is damaged. Rebuild the ZIP."],
    invalidEntryLength: ["ZIP 中央目录的条目长度无效。",
      "An entry has an invalid length in the ZIP central directory. Rebuild the ZIP."],
    nameTooLong: ["ZIP 条目名称超过 1024 字节。",
      "A ZIP name exceeds 1024 bytes. Shorten the path."],
    extraTooLong: ["ZIP 条目的扩展字段超过 4096 字节。",
      "A ZIP extra field exceeds 4096 bytes. Rebuild the ZIP with standard options."],
    spanned: ["此版本无法检查分卷 ZIP。",
      "Split ZIP archives are unsupported. Choose a single ZIP file."],
    internalAttributes: ["ZIP 条目使用了不支持的内部记录属性。",
      "A ZIP entry uses unsupported internal attributes. Rebuild it with standard options."],
    invalidSizeOrCrc: ["ZIP 条目的声明大小或 CRC 元数据无效。",
      "A ZIP entry has invalid declared size or CRC metadata. Rebuild the ZIP."],
    surplusCentral: ["ZIP 中央目录包含额外的记录。",
      "The ZIP central directory has extra records. Rebuild the ZIP."],
    descriptorRange: ["ZIP 数据描述符的范围无效。",
      "A ZIP data descriptor has an invalid length. Rebuild the ZIP."],
    descriptorMismatch: ["ZIP 数据描述符与中央目录不一致。",
      "A ZIP data descriptor disagrees with the central directory. Rebuild the ZIP."],
    localOverlap: ["ZIP 本地文件头的位置无效或发生重叠。",
      "A ZIP local header has an invalid or overlapping location. Rebuild the ZIP."],
    damagedLocal: ["ZIP 本地文件头损坏。",
      "A ZIP local header is damaged. Rebuild the ZIP."],
    localMetadataMismatch: ["ZIP 本地文件头与中央目录的元数据不一致。",
      "A ZIP local header disagrees with central directory metadata. Rebuild the ZIP."],
    localNameLength: ["ZIP 本地文件头与中央目录的名称长度不一致。",
      "A ZIP name length differs between the local header and central directory. Rebuild the ZIP."],
    entryOverlap: ["ZIP 条目声明的数据超出范围或与其他记录重叠。",
      "A ZIP entry claims data outside its range or overlapping another record. Rebuild the ZIP."],
    localNameMismatch: ["ZIP 本地文件头与中央目录的名称不一致。",
      "A ZIP name differs between the local header and central directory. Rebuild the ZIP."],
    surplusLocal: ["ZIP 本地记录边界包含多余数据。",
      "A ZIP local record contains extra bytes at its boundary. Rebuild the ZIP."],
    missingEnd: ["文件缺少有效的 ZIP 结束记录。",
      "The file lacks a valid ZIP end record. Select or rebuild a standard ZIP."],
    archiveLimit: ["ZIP 文件超过 128 MiB 的安全上限。",
      "The ZIP exceeds the 128 MiB safety limit. Choose a smaller ZIP."],
    invalidEnd: ["ZIP 结束记录无效。请重新压缩为不带归档注释或尾部额外数据的标准 ZIP。",
      "The ZIP end record is invalid. Rebuild a standard ZIP without archive comments or trailing data."],
    entryLimit: ["ZIP 超过 1000 个条目的安全上限。",
      "The ZIP exceeds the 1000-entry safety limit. Reduce the entry count."],
    centralLimit: ["ZIP 中央目录超过 4 MiB 的安全上限。",
      "The ZIP central directory exceeds the 4 MiB safety limit. Use shorter names or fewer entries."],
    centralRange: ["ZIP 中央目录的范围或条目数量无效。",
      "The ZIP central directory range or entry count is invalid. Rebuild the ZIP."],
    localRange: ["ZIP 本地记录范围无效，可能含有额外的前置数据。",
      "The ZIP local record range is invalid. Rebuild it without any leading data."],
  };

  function errorFor(lang) {
    const language = lang === 'en' ? 1 : 0;
    return (code) => new Error(MESSAGES[code][language]);
  }

  function word(view, offset) {
    return view.getUint16(offset, true);
  }

  function dword(view, offset) {
    return view.getUint32(offset, true);
  }

  function checkAbort(signal, error) {
    if (signal?.aborted) {
      throw new DOMException(error('cancelled').message, 'AbortError');
    }
  }

  async function yieldToBrowser(signal, error) {
    await new Promise((resume) => setTimeout(resume, 0));
    checkAbort(signal, error);
  }

  async function readBytes(file, from, to, signal, error) {
    checkAbort(signal, error);
    let bytes;
    try {
      bytes = new Uint8Array(await file.slice(from, to).arrayBuffer());
    } catch {
      checkAbort(signal, error);
      throw error('unreadable');
    }
    checkAbort(signal, error);
    if (bytes.length !== to - from) {
      throw error('truncated');
    }
    return bytes;
  }

  function decodeName(bytes, flags, error) {
    if (!(flags & UTF8_FLAG) && bytes.some((byte) => byte > 127)) {
      throw error('unmarkedName');
    }
    try {
      return utf8.decode(bytes);
    } catch {
      throw error('invalidUtf8');
    }
  }

  function pathComponentIssue(component, { allowWildcards = false } = {}) {
    if (!component || component.endsWith('.') || component.endsWith(' ')
        || INVALID_PATH_CHARACTER.test(component) || (!allowWildcards && PATH_WILDCARD.test(component))) {
      return 'unsafePath';
    }
    // A fixed device stem remains reserved when a pattern varies only its suffix.
    if (WINDOWS_DEVICE_NAME.test(component.split('.', 1)[0].trimEnd())) {
      return 'reservedName';
    }
    return null;
  }

  function registerPath(root, name, directory, error) {
    const path = directory ? name.slice(0, -1) : name;
    const segments = path.split('/');
    if (segments.length > LIMITS.maxPathDepth) {
      throw error('pathDepth');
    }
    if (segments.some((segment) => pathComponentIssue(segment))) {
      throw error('unsafePath');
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
          throw error('pathCollision');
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

  function checkEntryType(system, attributes, directory, error) {
    if (!ATTRIBUTE_SYSTEMS.includes(system)) {
      throw error('attributeSystem');
    }
    const mode = attributes >>> 28;
    const windowsDirectory = (attributes & 0x10) !== 0;
    // Reject volume labels, device entries, reparse points and Unix special files.
    if ((attributes & 0x0448) || (mode !== 0 && mode !== 4 && mode !== 8)) {
      throw error('specialEntry');
    }
    if (((windowsDirectory || mode === 4) && !directory) || (mode === 8 && directory)) {
      throw error('directoryMarker');
    }
  }

  function validExtraData(id, data, central, error) {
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
        throw error('zip64');
      case 0x7075:
      case 0x554e:
        throw error('alternateName');
      default:
        throw error('unsupportedExtra');
    }
  }

  function checkExtraFields(bytes, start, end, central, error) {
    if (start === end) return;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const seen = new Set();
    let offset = start;
    while (offset < end) {
      if (offset + 4 > end) {
        throw error('damagedExtra');
      }
      const id = word(view, offset);
      const dataStart = offset + 4;
      const next = dataStart + word(view, offset + 2);
      if (seen.has(id)) {
        throw error('duplicateExtra');
      }
      if (next > end || !validExtraData(id, bytes.subarray(dataStart, next), central, error)) {
        throw error('damagedExtra');
      }
      seen.add(id);
      offset = next;
    }
  }

  function checkFormat(version, flags, method, error) {
    if (flags & ENCRYPTION_FLAGS) {
      throw error('encrypted');
    }
    if (method !== 0 && method !== 8) {
      throw error('compression');
    }
    if (version === 45) {
      throw error('zip64');
    }
    if (version !== 10 && version !== 20) {
      throw error('unsupportedVersion');
    }
    const allowedFlags = UTF8_FLAG | DESCRIPTOR_FLAG | (method === 8 ? 0x0006 : 0);
    if ((flags & ~allowedFlags) !== 0) {
      throw error('unsupportedFlags');
    }
  }

  async function readCentralDirectory(bytes, count, signal, error) {
    const view = new DataView(bytes.buffer);
    const records = [];
    const paths = new Map();
    let offset = 0;

    for (let index = 0; index < count; index += 1) {
      if (offset + CENTRAL_LENGTH > bytes.length || dword(view, offset) !== CENTRAL_SIGNATURE) {
        throw error('damagedCentral');
      }
      const nameLength = word(view, offset + 28);
      const extraLength = word(view, offset + 30);
      const commentLength = word(view, offset + 32);
      const nameStart = offset + CENTRAL_LENGTH;
      const nameEnd = nameStart + nameLength;
      const next = nameEnd + extraLength + commentLength;
      if (!nameLength || next > bytes.length) {
        throw error('invalidEntryLength');
      }
      if (nameLength > LIMITS.maxNameBytes) {
        throw error('nameTooLong');
      }
      if (extraLength > LIMITS.maxExtraFieldBytes) {
        throw error('extraTooLong');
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
        throw error('zip64');
      }
      if (disk !== 0) {
        throw error('spanned');
      }
      checkFormat(version, flags, method, error);

      const originalName = bytes.subarray(nameStart, nameEnd);
      const name = decodeName(originalName, flags, error);
      const directory = name.endsWith('/');
      if (word(view, offset + 36) & ~1) {
        throw error('internalAttributes');
      }
      checkEntryType(bytes[offset + 5], dword(view, offset + 38), directory, error);
      checkExtraFields(bytes, nameEnd, nameEnd + extraLength, true, error);
      registerPath(paths, name, directory, error);
      if ((method === 0 && compressedSize !== size) || (size > 0 && compressedSize === 0)
          || (size === 0 && crc !== 0) || (directory && size !== 0)) {
        throw error('invalidSizeOrCrc');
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
      const done = index + 1;
      if (done % PROGRESS_INTERVAL === 0 && done < count) {
        await yieldToBrowser(signal, error);
      }
    }
    if (offset !== bytes.length) {
      throw error('surplusCentral');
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

  async function checkDescriptor(file, start, end, record, signal, error) {
    const length = end - start;
    if (length !== 12 && length !== 16) {
      throw error('descriptorRange');
    }
    const descriptor = new DataView((await readBytes(file, start, end, signal, error)).buffer);
    const signed = length === 16;
    if ((signed && dword(descriptor, 0) !== DESCRIPTOR_SIGNATURE)
        || !sameMetadata(descriptor, signed ? 4 : 0, record)) {
      throw error('descriptorMismatch');
    }
  }

  async function checkLocalRecord(file, record, boundary, signal, error) {
    const { originalName, localOffset, version, flags, method, timestamp, entry } = record;
    const headerEnd = localOffset + LOCAL_LENGTH;
    if (headerEnd > boundary) {
      throw error('localOverlap');
    }
    const header = new DataView((await readBytes(file, localOffset, headerEnd, signal, error)).buffer);
    if (dword(header, 0) !== LOCAL_SIGNATURE) {
      throw error('damagedLocal');
    }
    const hasDescriptor = (flags & DESCRIPTOR_FLAG) !== 0;
    if (word(header, 4) !== version || word(header, 6) !== flags || word(header, 8) !== method
        || dword(header, 10) !== timestamp || !sameMetadata(header, 14, record, hasDescriptor)) {
      throw error('localMetadataMismatch');
    }

    const nameLength = word(header, 26);
    const extraLength = word(header, 28);
    if (nameLength !== originalName.length) {
      throw error('localNameLength');
    }
    if (extraLength > LIMITS.maxExtraFieldBytes) {
      throw error('extraTooLong');
    }
    const dataStart = headerEnd + nameLength + extraLength;
    const dataEnd = dataStart + entry.compressedSize;
    if (dataEnd > boundary) {
      throw error('entryOverlap');
    }

    // Use the directory metadata to skip member data without reading it.
    const metadata = await readBytes(file, headerEnd, dataStart, signal, error);
    const name = metadata.subarray(0, nameLength);
    if (!name.every((byte, index) => byte === originalName[index])) {
      throw error('localNameMismatch');
    }
    checkExtraFields(metadata, nameLength, metadata.length, false, error);
    if (hasDescriptor) {
      await checkDescriptor(file, dataEnd, boundary, record, signal, error);
    } else if (dataEnd !== boundary) {
      throw error('surplusLocal');
    }
  }

  async function readZip(file, signal, onProgress, lang = 'zh-CN') {
    const error = errorFor(lang);
    checkAbort(signal, error);
    if (!Number.isSafeInteger(file?.size) || file.size < END_LENGTH || typeof file.slice !== 'function') {
      throw error('missingEnd');
    }
    if (file.size > LIMITS.maxArchiveBytes) {
      throw error('archiveLimit');
    }
    const endOffset = file.size - END_LENGTH;
    // Restrict the format to a comment-free end record so tail scanning never reads payload.
    const end = new DataView((await readBytes(file, endOffset, file.size, signal, error)).buffer);
    if (dword(end, 0) !== END_SIGNATURE || word(end, 20) !== 0) {
      throw error('invalidEnd');
    }
    const disk = word(end, 4);
    const directoryDisk = word(end, 6);
    const diskCount = word(end, 8);
    const count = word(end, 10);
    const directorySize = dword(end, 12);
    const directoryOffset = dword(end, 16);
    if ([disk, directoryDisk, diskCount, count].includes(ZIP64_WORD)
        || [directorySize, directoryOffset].includes(ZIP64_DWORD)) {
      throw error('zip64');
    }
    if (disk !== 0 || directoryDisk !== 0 || diskCount !== count) {
      throw error('spanned');
    }
    if (count > LIMITS.maxEntries) {
      throw error('entryLimit');
    }
    if (directorySize > LIMITS.maxCentralDirectoryBytes) {
      throw error('centralLimit');
    }
    if (directoryOffset + directorySize !== endOffset || count * CENTRAL_LENGTH > directorySize) {
      throw error('centralRange');
    }

    if (count > 0) onProgress?.({ done: 0, total: count });
    const directory = await readBytes(file, directoryOffset, endOffset, signal, error);
    const records = await readCentralDirectory(directory, count, signal, error);
    const ordered = [...records].sort((first, second) => first.localOffset - second.localOffset);
    if ((ordered[0]?.localOffset ?? directoryOffset) !== 0
        || (ordered[ordered.length - 1]?.localOffset ?? 0) > directoryOffset) {
      throw error('localRange');
    }

    for (let index = 0; index < ordered.length; index += 1) {
      const next = ordered[index + 1]?.localOffset ?? directoryOffset;
      await checkLocalRecord(file, ordered[index], next, signal, error);
      const done = index + 1;
      if (done % PROGRESS_INTERVAL === 0 || done === count) {
        onProgress?.({ done, total: count });
        checkAbort(signal, error);
        if (done < count) await yieldToBrowser(signal, error);
      }
    }
    if (count === 0) onProgress?.({ done: 0, total: 0 });
    checkAbort(signal, error);
    return { entries: records.map((record) => record.entry), archiveSize: file.size };
  }

  const api = Object.freeze({ readZip, registerPath, pathComponentIssue, LIMITS });
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    globalThis.SubmitZip = api;
  }
})();
