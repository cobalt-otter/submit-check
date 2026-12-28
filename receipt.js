(function () {
  'use strict';

  const APP_VERSION = '1.1.0';
  const SCHEMA_VERSION = 1;
  const CSV_CELL_MAX = 32768;
  const COPY = {
    'zh-CN': {
      title: '本地检查回执',
      result: '结果',
      time: '检查时间（UTC）',
      source: '来源',
      folder: '所选文件夹',
      archiveBytes: 'ZIP 文件字节数',
      entryCount: '条目数',
      fileCount: '文件数',
      fileBytes: '文件字节数合计',
      unavailable: '未获得',
      zipDeclared: 'ZIP 声明值',
      browserReported: '浏览器提供的值',
      findings: '检查明细',
      fix: '修复',
      rules: '已应用的规则（JSON）',
      scope: '检查范围',
      incomplete: '当前检查缺少生成完整回执所需的信息。请重新检查。',
      states: { pass: '通过（仅元数据）', fail: '失败', partial: '部分检查' },
      statuses: { pass: '通过', fail: '失败', unchecked: '未检查' },
      zipLimits: ['成员大小来自 ZIP 头的声明值。实际解压大小、CRC 和文件内容均未检查。'],
      folderLimits: [
        '文件大小来自浏览器提供的文件。文件内容和未列出文件的可读性均未检查。',
        '浏览器可能省略空文件夹或无法访问的文件。选择文件夹时没有 ZIP 大小或压缩信息。',
      ],
      fingerprint: '回执记录一次本地检查，未生成文件指纹。',
    },
    en: {
      title: 'Local validation receipt',
      result: 'Result',
      time: 'Checked at (UTC)',
      source: 'Source',
      folder: 'Selected folder',
      archiveBytes: 'ZIP file bytes',
      entryCount: 'Entries',
      fileCount: 'Files',
      fileBytes: 'Total file bytes',
      unavailable: 'Unavailable',
      zipDeclared: 'declared by ZIP headers',
      browserReported: 'reported by the browser',
      findings: 'Checks',
      fix: 'Fix',
      rules: 'Applied rules (JSON)',
      scope: 'Scope',
      incomplete: 'This result is missing information needed for a complete receipt. Run the check again.',
      states: { pass: 'Passed (metadata only)', fail: 'Failed', partial: 'Partial check' },
      statuses: { pass: 'Passed', fail: 'Failed', unchecked: 'Unchecked' },
      zipLimits: ['ZIP member sizes are claims in the archive headers. Decompressed size, CRC and file contents remain unchecked.'],
      folderLimits: [
        'File sizes come from browser-reported files. File contents and the readability of unlisted files remain unchecked.',
        'Browsers may omit empty folders or inaccessible files. ZIP size and compression are unavailable for a folder.',
      ],
      fingerprint: 'The receipt summarizes one local check and includes no file fingerprint.',
    },
  };

  function languageKey(language) {
    return language === 'en' ? 'en' : 'zh-CN';
  }

  function oneLine(value) {
    return value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').trim();
  }

  function basename(path) {
    if (typeof path !== 'string') return null;
    const separator = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
    return oneLine(path.slice(separator + 1).replace(/^[a-z]:/i, '')).slice(0, 1024) || null;
  }

  function copyRules(rules, incomplete) {
    if (!rules || Array.isArray(rules) || ![1, 2].includes(rules.version)) throw incomplete();
    try {
      return JSON.parse(JSON.stringify(rules));
    } catch {
      throw incomplete();
    }
  }

  function copyChecks(rows, incomplete) {
    if (!Array.isArray(rows) || rows.length === 0) throw incomplete();
    return rows.map((row) => {
      const { code, status, title } = row || {};
      const detail = row?.detail ?? '';
      const fix = row?.fix ?? '';
      if (typeof code !== 'string' || !code || typeof title !== 'string' || !title
        || typeof detail !== 'string' || typeof fix !== 'string'
        || !['pass', 'fail', 'unchecked'].includes(status)) {
        throw incomplete();
      }
      if ((code === 'content-integrity' && status !== 'unchecked')
        || (['metadata', 'resource-limit'].includes(code) && status !== 'pass')) {
        throw incomplete();
      }
      return { code, status, title, detail, fix };
    });
  }

  function resultState(checks, kind) {
    if (checks.some(({ status }) => status === 'fail')) return 'fail';
    if (kind === 'directory' || !checks.some(({ status }) => status === 'pass')
      || checks.some(({ code, status }) => status === 'unchecked' && code !== 'content-integrity')) {
      return 'partial';
    }
    return 'pass';
  }

  function sourceDetails(metadata, sourceName, incomplete) {
    const kind = metadata?.source ?? 'zip';
    const { archiveSize, entries } = metadata || {};
    if (!Array.isArray(entries) || !['zip', 'directory'].includes(kind)) throw incomplete();
    if (kind === 'zip' && (!Number.isSafeInteger(archiveSize) || archiveSize < 22)) throw incomplete();
    if (kind === 'directory' && (archiveSize !== null || entries.length === 0)) throw incomplete();

    let totalFileSize = 0;
    let fileCount = 0;
    for (const entry of entries) {
      const { size, directory } = entry || {};
      if (!Number.isSafeInteger(size) || size < 0 || typeof directory !== 'boolean') throw incomplete();
      if (directory) {
        if (size !== 0 || kind === 'directory') throw incomplete();
        continue;
      }
      totalFileSize += size;
      if (!Number.isSafeInteger(totalFileSize)) throw incomplete();
      fileCount += 1;
    }
    return {
      kind,
      name: basename(kind === 'directory' ? metadata.rootName ?? sourceName : sourceName),
      archiveSize,
      entryCount: entries.length,
      fileCount,
      totalFileSize,
      sizeBasis: kind === 'zip' ? 'zip-declared' : 'browser-reported',
    };
  }

  function create({ rules, metadata, rows, state, sourceName, language, checkedAt }) {
    const key = languageKey(language);
    const text = COPY[key];
    const incomplete = () => new Error(text.incomplete);
    const source = sourceDetails(metadata, sourceName, incomplete);
    const checks = copyChecks(rows, incomplete);
    if (state !== resultState(checks, source.kind)) throw incomplete();
    if (checkedAt !== undefined && (typeof checkedAt !== 'string'
      || new Date(checkedAt).toJSON() !== checkedAt)) {
      throw incomplete();
    }

    const limits = source.kind === 'zip' ? text.zipLimits : text.folderLimits;
    return {
      schemaVersion: SCHEMA_VERSION,
      appVersion: APP_VERSION,
      scope: 'metadata-only',
      language: key,
      ...(checkedAt === undefined ? {} : { checkedAt }),
      state,
      source,
      rules: copyRules(rules, incomplete),
      checks,
      limitations: [...limits, text.fingerprint],
    };
  }

  function toText(receipt) {
    const { source } = receipt;
    const text = COPY[languageKey(receipt.language)];
    const numbers = new Intl.NumberFormat(receipt.language);
    const type = source.kind === 'zip' ? 'ZIP' : text.folder;
    const basis = source.sizeBasis === 'zip-declared' ? text.zipDeclared : text.browserReported;
    const lines = [
      'SubmitCheck v' + receipt.appVersion,
      text.title,
      '',
      text.result + '  ' + text.states[receipt.state],
    ];
    if (receipt.checkedAt) lines.push(text.time + '  ' + receipt.checkedAt);
    lines.push(
      text.source + '  ' + type + (source.name ? ' · ' + source.name : ''),
      text.archiveBytes + '  ' + (source.archiveSize === null ? text.unavailable : numbers.format(source.archiveSize)),
      text.entryCount + '  ' + numbers.format(source.entryCount),
      text.fileCount + '  ' + numbers.format(source.fileCount),
      text.fileBytes + '  ' + numbers.format(source.totalFileSize) + ' (' + basis + ')',
      '',
      text.findings,
    );
    for (const check of receipt.checks) {
      lines.push('[' + text.statuses[check.status] + '] ' + oneLine(check.title));
      if (check.detail) lines.push('  ' + oneLine(check.detail));
      if (check.fix) lines.push('  ' + text.fix + '  ' + oneLine(check.fix));
    }
    lines.push('', text.rules, JSON.stringify(receipt.rules, null, 2), '', text.scope);
    for (const item of receipt.limitations) {
      lines.push('- ' + item);
    }
    return lines.join('\n') + '\n';
  }

  function csvCell(value) {
    let text = value === null || value === undefined ? '' : String(value);
    text = text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
    if (text.length > CSV_CELL_MAX) text = text.slice(0, CSV_CELL_MAX - 12) + '[truncated]';
    if (/^[\s\uFEFF]*[=+\-@]/.test(text)) text = "'" + text;
    return '"' + text.replace(/"/g, '""') + '"';
  }

  function toCsv(receipt) {
    const source = (receipt && receipt.source) || {};
    const checks = (receipt && Array.isArray(receipt.checks)) ? receipt.checks : [];
    const header = [
      'code', 'status', 'title', 'detail', 'fix',
      'source_kind', 'source_name', 'archive_size', 'entry_count', 'file_count', 'total_file_bytes',
    ];
    const rows = [header, ...checks.map((check) => [
      check.code, check.status, check.title, check.detail, check.fix,
      source.kind, source.name, source.archiveSize, source.entryCount, source.fileCount, source.totalFileSize,
    ])];
    return '\uFEFF' + rows.map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
  }

  function repairText(receipt) {
    const key = languageKey(receipt.language);
    const text = COPY[key];
    const items = receipt.checks.filter((check) => check.status === 'fail');
    const heading = key === 'en' ? 'Repair checklist' : '修复清单';
    const none = key === 'en' ? 'No failing items.' : '没有未通过项。';
    const lines = ['SubmitCheck v' + receipt.appVersion, heading, '',
      text.result + '  ' + text.states[receipt.state]];
    if (receipt.source && receipt.source.name) {
      lines.push(text.source + '  ' + oneLine(receipt.source.name));
    }
    lines.push('');
    if (!items.length) {
      lines.push(none);
    } else {
      for (const item of items) {
        lines.push('- [' + text.statuses[item.status] + '] ' + oneLine(item.title));
        if (item.detail) lines.push('  ' + oneLine(item.detail));
        if (item.fix) lines.push('  ' + text.fix + '  ' + oneLine(item.fix));
      }
    }
    return lines.join('\n') + '\n';
  }

  const api = Object.freeze({ create, toText, toCsv, repairText });
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    globalThis.SubmitReceipt = api;
  }
})();
