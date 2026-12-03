(function () {
  'use strict';

  const zip = typeof module === 'object' && module.exports ? require('./zip.js') : globalThis.SubmitZip;
  const { LIMITS, registerPath } = zip;
  const PROGRESS_INTERVAL = 64;
  const encoder = new TextEncoder();
  const MESSAGES = {
    cancelled: ['文件夹检查已取消。', 'The folder check was cancelled.'],
    empty: ['未找到可检查的文件。请用文件夹选择器选择非空文件夹。',
      'No files were available. Use the folder picker to select a non-empty folder.'],
    unreadable: ['浏览器无法读取所选文件夹的元数据。请重新选择文件夹。',
      'The browser could not read the selected folder metadata. Select the folder again.'],
    missingPath: ['浏览器未报告相对路径。请用文件夹选择器重新选择，或检查 ZIP。',
      'The browser did not report a relative path. Use the folder picker or check a ZIP.'],
    rootMismatch: ['文件来自不同的根文件夹。请重新选择一个文件夹。',
      'The files come from different root folders. Select a single folder.'],
    nameMismatch: ['文件名与浏览器提供的路径不一致。请重新选择文件夹。',
      'A filename disagrees with its reported path. Select the folder again.'],
    entryLimit: ['所选文件夹超过 1000 个文件的安全上限。请减少文件数量。',
      'The selection exceeds the 1000-file safety limit. Select fewer files.'],
    nameTooLong: ['所选文件夹名称或相对路径超过 1024 字节。请缩短路径。',
      'The folder name or a relative path exceeds 1024 bytes. Shorten the path.'],
    pathDepth: ['文件夹相对路径超过 64 层。请减少嵌套层数。',
      'A folder-relative path exceeds 64 levels. Use fewer nested folders.'],
    unsafePath: ['所选文件夹的路径不安全。请修正原名称后重新选择。',
      'The selected folder contains an unsafe path. Correct the original name and select it again.'],
    pathCollision: ['所选文件夹的路径重复或冲突。请修正原名称后重新选择。',
      'The selected folder contains duplicate or conflicting paths. Correct the names and select it again.'],
    invalidSize: ['无法获得准确的文件大小。请确认原文件可访问并重新选择。',
      'An exact file size is unavailable. Check that the file is accessible and select the folder again.'],
    totalSize: ['无法准确表示文件夹的总大小。请缩小选择范围。',
      'The total folder size cannot be represented exactly. Select a smaller folder.'],
  };

  function errorFor(lang) {
    const language = lang === 'en' ? 1 : 0;
    return (code) => new Error(MESSAGES[code][language]);
  }

  function checkAbort(signal, error) {
    if (signal?.aborted) {
      throw new DOMException(error('cancelled').message, 'AbortError');
    }
  }

  function selectionLength(fileList, error) {
    let count;
    try {
      count = fileList?.length;
    } catch {
      throw error('unreadable');
    }
    if (!Number.isSafeInteger(count) || count < 0) throw error('unreadable');
    if (count === 0) throw error('empty');
    if (count > LIMITS.maxEntries) throw error('entryLimit');
    return count;
  }

  function fileMetadata(fileList, index, error) {
    try {
      const file = fileList[index];
      return { path: file.webkitRelativePath, name: file.name, size: file.size };
    } catch {
      throw error('unreadable');
    }
  }

  function relativePath(path, filename, error) {
    if (typeof path !== 'string' || !path) throw error('missingPath');
    // Bound work even if a browser supplies an unusually long path.
    if (path.length > 2 * LIMITS.maxNameBytes + 1) throw error('nameTooLong');
    const prefixEnd = path.indexOf('/');
    if (prefixEnd === -1) throw error('missingPath');
    if (prefixEnd === 0 || path.endsWith('/')) throw error('unsafePath');
    const root = path.slice(0, prefixEnd);
    const name = path.slice(prefixEnd + 1);
    if (encoder.encode(root).length > LIMITS.maxNameBytes || encoder.encode(name).length > LIMITS.maxNameBytes) {
      throw error('nameTooLong');
    }
    if (name.slice(name.lastIndexOf('/') + 1) !== filename) throw error('nameMismatch');
    return { root, name };
  }

  async function readDirectory(fileList, signal, onProgress, lang = 'zh-CN') {
    const error = errorFor(lang);
    checkAbort(signal, error);

    const count = selectionLength(fileList, error);
    const entries = [];
    const paths = new Map();
    let rootName = null;
    let totalSize = 0;
    onProgress?.({ done: 0, total: count });

    // A picker reports files with a shared prefix. Use the selected folder as the submission root.
    for (let index = 0; index < count; index += 1) {
      checkAbort(signal, error);
      const { path, name: filename, size } = fileMetadata(fileList, index, error);
      const { root, name } = relativePath(path, filename, error);
      if (rootName === null) {
        registerPath(new Map(), root, false, error);
        rootName = root;
      } else if (rootName !== root) {
        throw error('rootMismatch');
      }
      registerPath(paths, name, false, error);
      if (!Number.isSafeInteger(size) || size < 0) throw error('invalidSize');
      totalSize += size;
      if (!Number.isSafeInteger(totalSize)) throw error('totalSize');

      entries.push({ name, size, directory: false, compressedSize: null });
      const done = index + 1;
      if (done % PROGRESS_INTERVAL === 0 || done === count) {
        onProgress?.({ done, total: count });
        if (done < count) await new Promise((resume) => setTimeout(resume, 0));
      }
    }
    checkAbort(signal, error);
    return { source: 'directory', rootName, archiveSize: null, entries };
  }

  const api = Object.freeze({ readDirectory });
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    globalThis.SubmitFiles = api;
  }
})();
