(function () {
  'use strict';

  const APP_VERSION = '1.1.0';
  const SCHEMA_VERSION = 1;
  const CSV_CELL_MAX = 32768;
  const BACKUP_MAX_RECEIPTS = 32;
  const BACKUP_MAX_BYTES = 512 * 1024;
  const BACKUP_MAX_DEPTH = 16;
  const BACKUP_MAX_NODES = 20000;
  const BACKUP_LIMITS = Object.freeze({
    maxReceipts: BACKUP_MAX_RECEIPTS,
    maxBytes: BACKUP_MAX_BYTES,
  });
  const FORBIDDEN_BACKUP_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
  const utf8Encoder = new TextEncoder();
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

  function backupFail(reason) {
    throw new Error('Invalid backup: ' + reason);
  }

  function isPlainRecord(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
  }

  function hasLoneSurrogate(value) {
    for (let index = 0; index < value.length; index += 1) {
      const code = value.charCodeAt(index);
      if (code >= 0xd800 && code <= 0xdbff) {
        const next = index + 1 < value.length ? value.charCodeAt(index + 1) : 0;
        if (next >= 0xdc00 && next <= 0xdfff) index += 1;
        else return true;
      } else if (code >= 0xdc00 && code <= 0xdfff) {
        return true;
      }
    }
    return false;
  }

  function scanBackupJson(value, budget, ancestors, depth) {
    if (depth > BACKUP_MAX_DEPTH) backupFail('nesting is too deep');
    if (typeof value === 'string') {
      if (hasLoneSurrogate(value)) backupFail('string contains an unpaired surrogate');
      if (value.length > 65536) backupFail('string is too long');
      budget.bytes += utf8Encoder.encode(value).length;
      if (budget.bytes > BACKUP_MAX_BYTES) backupFail('byte limit exceeded');
      return;
    }
    if (value === null || typeof value === 'boolean') return;
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) backupFail('number must be finite');
      return;
    }
    if (typeof value !== 'object') backupFail('value is not JSON-compatible');
    if (ancestors.has(value)) backupFail('cyclic reference');
    ancestors.add(value);
    budget.nodes += 1;
    if (budget.nodes > BACKUP_MAX_NODES) backupFail('too many values');

    if (Array.isArray(value)) {
      if (Object.getPrototypeOf(value) !== Array.prototype) backupFail('non-standard array');
      if (value.length > 2000) backupFail('array is too long');
      if (Object.keys(value).length !== value.length || Object.getOwnPropertySymbols(value).length) {
        backupFail('array has extra, sparse or symbol properties');
      }
      for (let index = 0; index < value.length; index += 1) {
        const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
        if (!descriptor || !descriptor.enumerable || !('value' in descriptor)) {
          backupFail('array index must be an enumerable data property');
        }
        scanBackupJson(value[index], budget, ancestors, depth + 1);
      }
    } else {
      if (!isPlainRecord(value) || Object.getOwnPropertySymbols(value).length) {
        backupFail('object must be a plain JSON object without symbols');
      }
      const keys = Object.keys(value);
      if (keys.length > 128) backupFail('too many object keys');
      for (const key of keys) {
        if (FORBIDDEN_BACKUP_KEYS.has(key)) backupFail('forbidden key ' + key);
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        if (!descriptor || !descriptor.enumerable || !('value' in descriptor)) {
          backupFail('properties must be enumerable data properties');
        }
        budget.bytes += utf8Encoder.encode(key).length;
        if (budget.bytes > BACKUP_MAX_BYTES) backupFail('byte limit exceeded');
        scanBackupJson(value[key], budget, ancestors, depth + 1);
      }
    }
    ancestors.delete(value);
  }

  function exactBackupKeys(value, required, optional = []) {
    if (!isPlainRecord(value)) backupFail('expected an object');
    for (const key of required) {
      if (!Object.hasOwn(value, key)) backupFail('missing field ' + key);
    }
    for (const key of Object.keys(value)) {
      if (!required.includes(key) && !optional.includes(key)) {
        backupFail('unknown field ' + key);
      }
    }
  }

  function backupText(value, maxLength, label, minLength = 0) {
    if (typeof value !== 'string' || value.length < minLength || value.length > maxLength) {
      backupFail(label + ' has an invalid length or type');
    }
    return value;
  }

  function backupInteger(value, min, max, label) {
    if (!Number.isSafeInteger(value) || value < min || value > max) {
      backupFail(label + ' is outside its integer bounds');
    }
    return value;
  }

  function cleanBackupReceipt(input) {
    exactBackupKeys(input, [
      'schemaVersion', 'appVersion', 'scope', 'language', 'state',
      'source', 'rules', 'checks', 'limitations',
    ], ['checkedAt']);
    if (input.schemaVersion !== SCHEMA_VERSION) backupFail('unsupported receipt schemaVersion');
    backupText(input.appVersion, 32, 'appVersion', 5);
    if (!/^\d+\.\d+\.\d+$/.test(input.appVersion)) backupFail('appVersion format');
    if (input.scope !== 'metadata-only') backupFail('scope');
    if (input.language !== 'zh-CN' && input.language !== 'en') backupFail('language');
    if (!['pass', 'fail', 'partial'].includes(input.state)) backupFail('state');
    let checkedAt;
    if (Object.hasOwn(input, 'checkedAt')) {
      checkedAt = backupText(input.checkedAt, 32, 'checkedAt', 20);
      let roundTrip = false;
      try {
        roundTrip = new Date(checkedAt).toISOString() === checkedAt;
      } catch {
        roundTrip = false;
      }
      if (!roundTrip) backupFail('checkedAt must be canonical ISO UTC time');
    }

    exactBackupKeys(input.source, [
      'kind', 'name', 'archiveSize', 'entryCount', 'fileCount', 'totalFileSize', 'sizeBasis',
    ]);
    const source = input.source;
    if (source.kind !== 'zip' && source.kind !== 'directory') backupFail('source.kind');
    if (source.name !== null) backupText(source.name, 1024, 'source.name');
    if (source.kind === 'zip') {
      backupInteger(source.archiveSize, 22, Number.MAX_SAFE_INTEGER, 'source.archiveSize');
      if (source.sizeBasis !== 'zip-declared') backupFail('source.sizeBasis');
    } else {
      if (source.archiveSize !== null) backupFail('directory archiveSize must be null');
      if (source.sizeBasis !== 'browser-reported') backupFail('source.sizeBasis');
    }
    const entryCount = backupInteger(source.entryCount, source.kind === 'directory' ? 1 : 0, 1000, 'entryCount');
    const fileCount = backupInteger(source.fileCount, 0, Math.min(1000, entryCount), 'fileCount');
    const totalFileSize = backupInteger(source.totalFileSize, 0, Number.MAX_SAFE_INTEGER, 'totalFileSize');

    if (!isPlainRecord(input.rules) || (input.rules.version !== 1 && input.rules.version !== 2)) {
      backupFail('rules must be a plain object with version 1 or 2');
    }
    if (!Array.isArray(input.checks) || input.checks.length === 0 || input.checks.length > 1000) {
      backupFail('checks count');
    }
    const checks = input.checks.map((row) => {
      exactBackupKeys(row, ['code', 'status', 'title', 'detail', 'fix']);
      if (!['pass', 'fail', 'unchecked'].includes(row.status)) backupFail('check status');
      return {
        code: backupText(row.code, 128, 'check.code', 1),
        status: row.status,
        title: backupText(row.title, 4096, 'check.title', 1),
        detail: backupText(row.detail, 32768, 'check.detail'),
        fix: backupText(row.fix, 32768, 'check.fix'),
      };
    });
    if (!Array.isArray(input.limitations) || input.limitations.length === 0 || input.limitations.length > 32) {
      backupFail('limitations count');
    }
    const limitations = input.limitations.map((item) => backupText(item, 4096, 'limitation', 1));

    return {
      schemaVersion: SCHEMA_VERSION,
      appVersion: input.appVersion,
      scope: 'metadata-only',
      language: input.language,
      ...(checkedAt === undefined ? {} : { checkedAt }),
      state: input.state,
      source: {
        kind: source.kind,
        name: source.name,
        archiveSize: source.archiveSize,
        entryCount,
        fileCount,
        totalFileSize,
        sizeBasis: source.sizeBasis,
      },
      rules: JSON.parse(JSON.stringify(input.rules)),
      checks,
      limitations,
    };
  }

  function validateBackup(obj) {
    const budget = { bytes: 0, nodes: 0 };
    scanBackupJson(obj, budget, new Set(), 0);
    exactBackupKeys(obj, ['format', 'schemaVersion', 'receipts']);
    if (obj.format !== 'submitcheck-receipt-backup') backupFail('format');
    if (obj.schemaVersion !== 1) backupFail('unsupported schemaVersion');
    if (!Array.isArray(obj.receipts) || obj.receipts.length === 0
      || obj.receipts.length > BACKUP_MAX_RECEIPTS) {
      backupFail('receipts count must be 1..' + BACKUP_MAX_RECEIPTS);
    }
    const normalized = {
      format: 'submitcheck-receipt-backup',
      schemaVersion: 1,
      receipts: obj.receipts.map(cleanBackupReceipt),
    };
    if (utf8Encoder.encode(JSON.stringify(normalized, null, 2) + '\n').length > BACKUP_MAX_BYTES) {
      backupFail('serialized UTF-8 byte limit exceeded');
    }
    return normalized;
  }

  function serializeBackup(state) {
    const receipts = Array.isArray(state) ? state
      : isPlainRecord(state) && Object.keys(state).length === 1 && Object.hasOwn(state, 'receipts')
        ? state.receipts : null;
    if (!receipts) backupFail('state must be a receipt array or {receipts}');
    const normalized = validateBackup({
      format: 'submitcheck-receipt-backup',
      schemaVersion: 1,
      receipts,
    });
    return JSON.stringify(normalized, null, 2) + '\n';
  }

  function cleanIcsInput(value, maxPoints = 1000) {
    const input = String(value ?? '');
    let wellFormed = '';
    for (let index = 0; index < input.length; index += 1) {
      const code = input.charCodeAt(index);
      if (code >= 0xd800 && code <= 0xdbff && index + 1 < input.length) {
        const next = input.charCodeAt(index + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          wellFormed += input[index] + input[index + 1];
          index += 1;
          continue;
        }
      }
      wellFormed += code >= 0xd800 && code <= 0xdfff ? '\uFFFD' : input[index];
    }
    return Array.from(wellFormed).slice(0, maxPoints).join('');
  }

  function icsText(value, maxPoints = 1000) {
    const clean = cleanIcsInput(value, maxPoints)
      .replace(/\r\n?|\n/g, '\n')
      .replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '');
    return clean
      .replace(/\\/g, '\\\\')
      .replace(/\n/g, '\\n')
      .replace(/;/g, '\\;')
      .replace(/,/g, '\\,');
  }

  function foldIcsLine(value) {
    if (/\r|\n/.test(value)) throw new Error('Internal ICS line contains an unfolded newline.');
    const parts = [''];
    let bytes = 0;
    let capacity = 75;
    for (const character of value) {
      const size = utf8Encoder.encode(character).length;
      if (bytes + size > capacity) {
        parts.push('');
        bytes = 0;
        capacity = 74; // Reserve one byte for the RFC 5545 continuation space.
      }
      parts[parts.length - 1] += character;
      bytes += size;
    }
    return parts.map((part, index) => (index ? ' ' : '') + part).join('\r\n');
  }

  function icsUtcDate(date) {
    const pad = (number, width = 2) => String(number).padStart(width, '0');
    return pad(date.getUTCFullYear(), 4) + pad(date.getUTCMonth() + 1)
      + pad(date.getUTCDate()) + 'T' + pad(date.getUTCHours())
      + pad(date.getUTCMinutes()) + pad(date.getUTCSeconds()) + 'Z';
  }

  function icsHash(text) {
    let hash = 0x811c9dc5;
    for (let index = 0; index < text.length; index += 1) {
      hash ^= text.charCodeAt(index);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash.toString(16).padStart(8, '0');
  }

  function toIcs(receipt, dueAt) {
    if (!receipt || typeof receipt !== 'object' || !Array.isArray(receipt.checks)
      || receipt.checks.length > 2000 || receipt.checks.some((row) => !row || typeof row !== 'object')) {
      throw new Error('A receipt with a bounded checks array is required.');
    }
    if (typeof dueAt === 'string') {
      if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(dueAt)) {
        throw new Error('dueAt must be an ISO date-time string with timezone or a Date.');
      }
    } else if (!(dueAt instanceof Date)) {
      throw new Error('dueAt must be an ISO date-time string with timezone or a Date.');
    }
    const due = dueAt instanceof Date ? new Date(dueAt.getTime()) : new Date(dueAt);
    if (!Number.isFinite(due.getTime()) || due.getUTCFullYear() < 1970 || due.getUTCFullYear() > 9999) {
      throw new Error('dueAt year must be between 1970 and 9999.');
    }
    let stamp = new Date(0);
    if (typeof receipt.checkedAt === 'string') {
      const candidate = new Date(receipt.checkedAt);
      if (Number.isFinite(candidate.getTime())) stamp = candidate;
    }
    const end = new Date(due.getTime() + 15 * 60 * 1000);
    if (end.getUTCFullYear() > 9999) throw new Error('dueAt is too close to the maximum calendar year.');
    const english = receipt.language === 'en';
    const copy = english ? {
      fallbackName: 'submission',
      summary: (count, name) => count
        ? 'SubmitCheck deadline: ' + name + ' (' + count + ' item(s) to fix)'
        : 'SubmitCheck review: ' + name,
      result: 'Result', source: 'Source', fix: 'Fix',
      none: 'No failing or unfinished metadata items. File contents and CRC were not verified.',
      more: (count) => '+' + count + ' additional item(s); see the full receipt.',
      scope: 'Metadata-only reminder. Review the receipt for scope and limitations.',
      alarm: 'SubmitCheck deadline review',
      statuses: { fail: 'fail', unchecked: 'unchecked' },
    } : {
      fallbackName: '提交包',
      summary: (count, name) => count
        ? 'SubmitCheck 截止：' + name + '（' + count + ' 项待处理）'
        : 'SubmitCheck 复查：' + name,
      result: '结果', source: '来源', fix: '修复',
      none: '没有失败或未完成项；文件内容与 CRC 未验证。',
      more: (count) => '另有 ' + count + ' 项未展开，请查看完整回执。',
      scope: '仅为元数据检查提醒，请结合回执中的检查范围说明。',
      alarm: 'SubmitCheck 截止修复提醒',
      statuses: { fail: '失败', unchecked: '未检查' },
    };
    const rawName = receipt.source && typeof receipt.source.name === 'string' && receipt.source.name
      ? receipt.source.name : copy.fallbackName;
    const actionable = receipt.checks.filter((row) =>
      row.status === 'fail' || (row.status === 'unchecked' && row.code !== 'content-integrity'));
    const shown = actionable.slice(0, 100);
    const description = [
      'SubmitCheck v' + cleanIcsInput(receipt.appVersion || '', 32) + ' · ' + copy.result + ' ' + cleanIcsInput(receipt.state || '', 32),
      copy.source + ': ' + cleanIcsInput(rawName, 120),
      '',
      ...shown.flatMap((row) => {
        const lines = ['- [' + (copy.statuses[row.status] || row.status) + '] ' + cleanIcsInput(row.title, 200)];
        if (row.fix) lines.push('  ' + copy.fix + ': ' + cleanIcsInput(row.fix, 300));
        return lines;
      }),
      ...(actionable.length > shown.length ? [copy.more(actionable.length - shown.length)] : []),
      ...(actionable.length === 0 ? [copy.none] : []),
      '',
      copy.scope,
    ].join('\n');
    const dueIso = due.toISOString();
    const uidSeed = [cleanIcsInput(receipt.checkedAt || '', 64), dueIso, String(actionable.length),
      cleanIcsInput(rawName, 120)].join('|');
    const uid = 'submitcheck-' + icsHash(uidSeed) + icsHash([...uidSeed].reverse().join('')) + '@submitcheck.local';
    const summary = icsText(copy.summary(actionable.length, rawName), 300);

    return [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//SubmitCheck//Receipt Deadline Reminder//EN',
      'CALSCALE:GREGORIAN',
      'METHOD:PUBLISH',
      'BEGIN:VEVENT',
      'UID:' + uid,
      'DTSTAMP:' + icsUtcDate(stamp),
      'DTSTART:' + icsUtcDate(due),
      'DTEND:' + icsUtcDate(end),
      'SUMMARY:' + summary,
      'DESCRIPTION:' + icsText(description, 20000),
      'STATUS:CONFIRMED',
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      'DESCRIPTION:' + icsText(copy.alarm, 100),
      'TRIGGER:-PT1H',
      'END:VALARM',
      'END:VEVENT',
      'END:VCALENDAR',
    ].map(foldIcsLine).join('\r\n') + '\r\n';
  }

  const api = Object.freeze({
    create, toText, toCsv, repairText, validateBackup, serializeBackup, toIcs, BACKUP_LIMITS,
  });
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    globalThis.SubmitReceipt = api;
  }
})();
