(() => {
  'use strict';

  const element = id => document.getElementById(id);
  const maxRulesBytes = 64 * 1024;
  const pageSize = 50;
  const encoder = new TextEncoder();
  const decoder = new TextDecoder('utf-8', {fatal: true});
  const fields = {
    requiredPatterns: ['required-patterns', 'lines'],
    optionalPatterns: ['optional-patterns', 'lines'],
    forbiddenPatterns: ['forbidden-patterns', 'lines'],
    allowedExtensions: ['allowed-extensions', 'lines'],
    maxFileBytes: ['max-file-bytes', 'number'],
    maxZipBytes: ['max-zip-bytes', 'number'],
    maxTotalBytes: ['max-total-bytes', 'number'],
    maxFiles: ['max-files', 'number'],
    maxDepth: ['max-depth', 'number'],
    topLevel: ['top-level', 'text'],
  };
  const submissionPick = element('zip-file');
  const rulesPick = element('rules-file');
  const directoryPick = element('directory-file');
  const folderSupported = 'webkitdirectory' in directoryPick;
  const fileSelection = {rules: null, submission: null, ruleIssue: null, submissionIssue: null};
  const report = element('summary');
  const progressBar = element('scan-progress');
  const cancelButton = element('cancel-check');
  const defaultDraft = SubmitRules.presets.coursework;
  let language = 'zh-CN';
  let checkId = 0;
  let activeRead;
  let activeRules;
  let draftSource;
  let draftInvalid = false;
  let appliedMessage = false;
  let receipt;
  let receiptArchive = [];
  let archiveStatus = null;
  let resultRows = [];
  let visibleRows = 0;
  let lastProgressPercent;
  const downloadUrls = new Map();

  function t(key, ...values) {
    const value = SubmitCopy[language][key];
    return typeof value === 'function' ? value(...values) : value;
  }

  function showState(state, title, detail) {
    const controlsFocused = document.activeElement === cancelButton;
    report.dataset.state = state;
    element('status-mark').textContent = {
      waiting: '…', running: '…', cancelled: '×', pass: '✓', fail: '!',
      partial: '◐', error: '!',
    }[state];
    element('status-title').textContent = t(title);
    element('status-detail').textContent = detail;
    element('scan-controls').hidden = state !== 'running';
    element('retry-check').hidden = state !== 'cancelled';
    if (controlsFocused && state !== 'running') report.focus({preventScroll: true});
  }

  function setReceiptActions(note) {
    element('receipt-actions').hidden = !note;
    element('receipt-note').textContent = note ? t(note) : '';
    element('receipt-text').disabled = !receipt;
    element('receipt-json').disabled = !receipt;
    element('receipt-csv').disabled = !receipt;
    element('receipt-fixes').disabled = !receipt;
    element('receipt-ics').disabled = !receipt;
  }

  function refreshReceiptArchive(status) {
    if (status !== undefined) archiveStatus = status;
    const note = archiveStatus
      ? t(archiveStatus.key, ...(archiveStatus.values || []))
      : receiptArchive.length ? t('receiptBackupCount', receiptArchive.length) : t('receiptBackupEmpty');
    element('receipt-backup-note').textContent = note;
    const select = element('receipt-backup-selected');
    select.replaceChildren();
    receiptArchive.forEach((item, index) => {
      const option = document.createElement('option');
      option.value = String(index);
      option.textContent = (index + 1) + ' · ' + t(item.state) + ' · '
        + (item.source.name || item.source.kind) + (item.checkedAt ? ' · ' + item.checkedAt : '');
      select.append(option);
    });
    const empty = receiptArchive.length === 0;
    select.disabled = empty;
    element('receipt-backup-export').disabled = empty;
    element('receipt-backup-item').disabled = empty;
    element('receipt-backup-clear').disabled = empty;
  }

  function addReceiptsToArchive(items) {
    const merged = new Map(receiptArchive.map(item => [JSON.stringify(item), item]));
    for (const item of items) merged.set(JSON.stringify(item), item);
    try {
      // Validate count/bytes atomically and keep canonical, detached plain objects.
      receiptArchive = JSON.parse(SubmitReceipt.serializeBackup([...merged.values()])).receipts;
    } catch {
      return false;
    }
    refreshReceiptArchive(null);
    return true;
  }

  function beginChange() {
    checkId += 1;
    activeRead?.abort();
    activeRead = undefined;
    receipt = undefined;
    setReceiptActions();
    resultRows = [];
    visibleRows = 0;
    element('results').replaceChildren();
    element('more-results').hidden = true;
    element('visible-count').textContent = '';
    progressBar.removeAttribute('value');
    progressBar.removeAttribute('max');
    element('scan-count').textContent = '';
    lastProgressPercent = undefined;
    return checkId;
  }

  function progress(ticket, {done, total}) {
    if (ticket !== checkId) return;
    const percent = total > 0 ? Math.floor(100 * done / total) : 100;
    if (lastProgressPercent === percent && done !== total) return;
    lastProgressPercent = percent;
    progressBar.max = Math.max(1, total);
    progressBar.value = total === 0 ? 1 : done;
    element('scan-count').textContent = t('progressCount', done, total);
  }

  function textNode(parent, tag, text, className) {
    const node = document.createElement(tag);
    node.className = className;
    node.textContent = text;
    parent.append(node);
    return node;
  }

  function rowPriority(row) {
    if (row.status === 'fail') return 0;
    if (row.status === 'unchecked' && row.code !== 'content-integrity') return 1;
    return row.status === 'pass' ? 2 : 3;
  }

  function showMore(focusAdded = false) {
    const stop = Math.min(visibleRows + pageSize, resultRows.length);
    const fragment = document.createDocumentFragment();
    for (const row of resultRows.slice(visibleRows, stop)) {
      const item = document.createElement('li');
      item.dataset.status = row.status;
      if (row.code) item.dataset.code = row.code;
      textNode(item, 'span', t(row.status), 'tag');
      const body = document.createElement('div');
      textNode(body, 'h3', row.title, 'row-title');
      textNode(body, 'p', row.detail, 'row-detail');
      if (row.fix) textNode(body, 'p', row.fix, 'row-fix');
      item.append(body);
      fragment.append(item);
    }
    const firstAdded = fragment.firstElementChild;
    element('results').append(fragment);
    visibleRows = stop;
    element('more-results').hidden = resultRows.length <= pageSize;
    element('show-more').hidden = visibleRows === resultRows.length;
    element('visible-count').textContent = t('visibleCount', visibleRows, resultRows.length);
    if (focusAdded && firstAdded) {
      firstAdded.tabIndex = -1;
      firstAdded.focus();
    }
  }

  function displayRows(rows) {
    resultRows = [...rows].sort((left, right) => rowPriority(left) - rowPriority(right));
    showMore();
  }

  function refreshSelections() {
    const {rules, submission, ruleIssue, submissionIssue} = fileSelection;
    element('rules-name').textContent = rules?.file?.name
      || (rules?.label ? t(rules.label) : t('rulesNone'));
    element('rules-action').textContent = t(rules ? 'rulesReplace' : 'rulesChoose');
    element('zip-name').textContent = submission?.file?.name
      || (submission ? submission.label || t('folderName') : t('zipNone'));
    element('zip-action').textContent = t(submission?.kind === 'zip' ? 'zipReplace' : 'zipChoose');
    element('clear').disabled = !(rules || submission || ruleIssue || submissionIssue || draftSource);
    element('export-rules').disabled = !activeRules || Boolean(draftSource);
    element('revert-draft').hidden = !draftSource;

    const formDraft = draftSource === 'form';
    const jsonDraft = draftSource === 'json';
    element('rules-form-fields').disabled = jsonDraft;
    element('form-draft-note').hidden = !jsonDraft;
    element('rules-json').readOnly = formDraft;
    element('apply-json').disabled = formDraft;
    element('json-draft-note').hidden = !formDraft;

    const version = activeRules?.version;
    element('editor-version').textContent = t(version === 1 ? 'version1' : version === 2 ? 'version2' : 'newDraft');
    element('rules-form').hidden = version === 1;
    const feedback = element('draft-feedback');
    const invalidInput = document.querySelector('#rules-editor [aria-invalid="true"]');
    if (invalidInput) {
      element('revert-draft').before(feedback);
      invalidInput.removeAttribute('aria-invalid');
      invalidInput.removeAttribute('aria-errormessage');
    }
    feedback.dataset.error = 'false';
    feedback.textContent = draftSource ? t('draftPending') : appliedMessage ? t('applied') : '';
  }

  function serializeRules(rules) {
    const formatted = JSON.stringify(rules, null, 2) + '\n';
    if (encoder.encode(formatted).length <= maxRulesBytes) return formatted;
    const compact = JSON.stringify(rules);
    if (encoder.encode(compact).length <= maxRulesBytes) return compact;
    throw new Error(t('ruleTooBig'));
  }

  function setEditors(rules, json = serializeRules(rules)) {
    element('rules-json').value = json;
    if (rules.version !== 2) return;
    for (const [key, [id, kind]] of Object.entries(fields)) {
      element(id).value = kind === 'lines' ? rules[key].join('\n') : rules[key];
    }
  }

  function fromForm() {
    const raw = {version: 2};
    for (const [key, [id, kind]] of Object.entries(fields)) {
      const input = element(id);
      if (kind === 'lines') raw[key] = input.value.split(/\r\n?|\n/u).filter(line => line !== '');
      else if (kind === 'number') raw[key] = input.valueAsNumber;
      else raw[key] = input.value;
    }
    return raw;
  }

  function parseRulesJson(value) {
    try {
      return JSON.parse(value);
    } catch {
      throw new Error(t('invalidJson'));
    }
  }

  function draftRules(mode) {
    let raw;
    if (mode === 'form') raw = fromForm();
    else {
      const json = element('rules-json').value;
      if (encoder.encode(json).length > maxRulesBytes) throw new Error(t('ruleTooBig'));
      raw = parseRulesJson(json);
    }
    const rules = SubmitRules.validateRules(raw, language);
    return {rules, json: serializeRules(rules)};
  }

  async function loadRules(file) {
    if (file.size > maxRulesBytes) throw new Error(t('ruleTooBig'));
    let bytes;
    try {
      bytes = await file.arrayBuffer();
    } catch {
      throw new Error(t('readError'));
    }
    let raw;
    try {
      raw = decoder.decode(bytes);
    } catch {
      throw new Error(t('invalidJson'));
    }
    const rules = SubmitRules.validateRules(parseRulesJson(raw), language);
    return {rules, json: serializeRules(rules)};
  }

  function messageFor(error) {
    return typeof error?.message === 'string' && error.message ? error.message : t('readError');
  }

  function showError(detail, source) {
    const fix = source === 'zip' ? 'fixZip' : source === 'directory' ? 'fixDirectory' : 'fixRules';
    showState('error', 'error', detail);
    displayRows([{status: 'unchecked', title: t('checkTitle'), detail: t('checkUnavailable'), fix: t(fix)}]);
  }

  function showInvalidDraft(error, moveFocus = false) {
    const reason = messageFor(error);
    const editorNotice = element('draft-feedback');
    editorNotice.dataset.error = 'true';
    editorNotice.textContent = reason;
    showState('error', 'error', reason);
    const inputId = draftSource === 'json' ? 'rules-json' : fields[error.field]?.[0];
    const input = inputId && element(inputId);
    if (input) {
      (input.closest('label') || input).after(editorNotice);
      input.setAttribute('aria-invalid', 'true');
      input.setAttribute('aria-errormessage', editorNotice.id);
    }
    if (moveFocus) (input || editorNotice).focus();
  }

  function expectedUnchecked(row, source) {
    return row.code === 'content-integrity' || (source === 'directory' && row.code === 'zip-size');
  }

  function finishCheck(rules, metadata, source, sourceName, metadataRead) {
    const rows = SubmitRules.evaluate(rules, metadata, language);
    const failures = rows.filter(row => row.status === 'fail').length;
    const missing = rows.some(row => row.status === 'unchecked' && !expectedUnchecked(row, source));
    const state = failures ? 'fail' : missing || source === 'directory' ? 'partial' : 'pass';
    displayRows(rows);
    if (state === 'fail') showState(state, 'failed', t('failedDetail', failures));
    else if (state === 'partial') showState(state, 'partial', t(source === 'directory' ? 'partialDirectory' : 'partialZip'));
    else showState(state, 'passed', t('passedDetail'));

    if (!metadataRead || missing) {
      setReceiptActions('receiptSkipped');
      return;
    }
    try {
      receipt = SubmitReceipt.create({
        rules, metadata, rows: resultRows, state, sourceName, language, checkedAt: new Date().toISOString(),
      });
      if (!addReceiptsToArchive([receipt])) {
        refreshReceiptArchive({key: 'receiptBackupFull'});
      }
      setReceiptActions('receiptReady');
    } catch {
      setReceiptActions('receiptFailed');
    }
  }

  async function inspect() {
    const ticket = beginChange();
    refreshSelections();
    const {rules: rulesChoice, submission, ruleIssue, submissionIssue} = fileSelection;
    if (draftSource) {
      if (draftInvalid) {
        try {
          draftRules(draftSource);
        } catch (error) {
          showInvalidDraft(error);
          return;
        }
      }
      showState('waiting', 'draftWaiting', t('draftPending'));
      return;
    }
    if (ruleIssue) {
      showError(t(...ruleIssue), 'rules');
      return;
    }
    if (submissionIssue) {
      showError(t(...submissionIssue.issue), submissionIssue.kind);
      return;
    }
    if (!rulesChoice) {
      showState('waiting', submission ? 'waitingRules' : 'waiting', t(submission ? 'waitingRulesDetail' : 'waitingDetail'));
      return;
    }

    const controller = new AbortController();
    activeRead = controller;
    const onProgress = update => progress(ticket, update);
    let source = 'rules';
    try {
      if (!activeRules) {
        showState('running', 'openingRules', t('openingRulesDetail'));
        const {rules, json} = await loadRules(rulesChoice.file);
        if (ticket !== checkId) return;
        activeRules = rules;
        setEditors(rules, json);
        refreshSelections();
      }
      if (!submission) {
        showState('waiting', 'waitingSubmission', t('waitingSubmissionDetail'));
        return;
      }
      source = submission.kind;
      showState('running', 'scanning', t(source === 'zip' ? 'scanningZip' : 'scanningDirectory'));
      if (source === 'zip') {
        const size = submission.file.size;
        const limit = SubmitZip.LIMITS.maxArchiveBytes;
        if (size > limit) throw new Error(t('zipTooBig', limit / 1024 / 1024));
        if (size > activeRules.maxZipBytes) {
          finishCheck(activeRules, {source: 'zip', archiveSize: size, entries: []}, source, submission.file.name, false);
          return;
        }
        const metadata = await SubmitZip.readZip(submission.file, controller.signal, onProgress, language);
        if (ticket !== checkId) return;
        finishCheck(activeRules, {...metadata, source}, source, submission.file.name, true);
      } else {
        const metadata = await SubmitFiles.readDirectory(submission.files, controller.signal, onProgress, language);
        if (ticket !== checkId) return;
        submission.label = metadata.rootName || submission.label;
        refreshSelections();
        finishCheck(activeRules, metadata, source, metadata.rootName || submission.label, true);
      }
    } catch (error) {
      if (ticket !== checkId) return;
      showError(messageFor(error), source);
    } finally {
      if (ticket === checkId) activeRead = undefined;
    }
  }

  function resetEditor() {
    appliedMessage = false;
    draftSource = undefined;
    draftInvalid = false;
    setEditors(activeRules || defaultDraft);
  }

  function activateRules(rules, label, json) {
    activeRules = rules;
    fileSelection.rules = {label};
    fileSelection.ruleIssue = null;
    draftSource = undefined;
    draftInvalid = false;
    appliedMessage = true;
    setEditors(rules, json);
    void inspect();
  }

  function applyDraft(mode) {
    if (draftSource && draftSource !== mode) return;
    try {
      const {rules, json} = draftRules(mode);
      activateRules(rules, 'editedRules', json);
    } catch (error) {
      draftSource = mode;
      draftInvalid = true;
      beginChange();
      refreshSelections();
      showInvalidDraft(error, true);
    }
  }

  function markDraftChanged(mode) {
    if (draftSource && (draftSource !== mode || !draftInvalid)) return;
    draftSource = mode;
    draftInvalid = false;
    void inspect();
  }

  function chooseFile(kind, incoming) {
    if (!incoming.length) return;
    const file = incoming.length === 1 ? incoming[0] : null;
    if (kind === 'rules') {
      activeRules = undefined;
      resetEditor();
      fileSelection.rules = file ? {file} : null;
      fileSelection.ruleIssue = file ? null : ['oneRules'];
    } else {
      fileSelection.submission = file ? {kind: 'zip', file} : null;
      fileSelection.submissionIssue = file ? null : {kind: 'zip', issue: ['oneZip']};
    }
    void inspect();
  }

  function chooseDirectory(incoming) {
    const limit = SubmitZip.LIMITS.maxEntries;
    if (!incoming.length) {
      fileSelection.submission = null;
      fileSelection.submissionIssue = {kind: 'directory', issue: ['folderEmpty']};
    } else if (incoming.length > limit) {
      fileSelection.submission = null;
      fileSelection.submissionIssue = {kind: 'directory', issue: ['folderTooMany', limit]};
    } else {
      const files = Array.from(incoming);
      const firstPath = files[0].webkitRelativePath;
      const label = firstPath?.includes('/') ? firstPath.split('/', 1)[0] : '';
      fileSelection.submission = {kind: 'directory', files, label};
      fileSelection.submissionIssue = null;
    }
    void inspect();
  }

  function listenToPicker(input, pick) {
    input.addEventListener('change', () => {
      pick(input.files);
      // Keep the chosen File references so edited files can be picked again by name.
      input.value = '';
    });
  }

  function hasFiles(transfer) {
    return Array.from(transfer?.types || []).includes('Files');
  }

  function listenToDrop(zone, kind) {
    zone.addEventListener('dragover', event => {
      if (!hasFiles(event.dataTransfer)) return;
      event.preventDefault();
      zone.classList.add('dragging');
      event.dataTransfer.dropEffect = 'copy';
    });
    zone.addEventListener('dragleave', event => {
      if (!zone.contains(event.relatedTarget)) zone.classList.remove('dragging');
    });
    zone.addEventListener('drop', event => {
      event.preventDefault();
      zone.classList.remove('dragging');
      const {files, items} = event.dataTransfer;
      const first = items?.[0];
      const directory = first?.webkitGetAsEntry?.()?.isDirectory;
      if (kind === 'zip' && (directory || (!files.length && hasFiles(event.dataTransfer)))) {
        fileSelection.submission = null;
        fileSelection.submissionIssue = {
          kind: 'directory', issue: [folderSupported ? 'folderDrop' : 'folderUnavailable'],
        };
        void inspect();
      } else chooseFile(kind, files);
    });
  }

  function applyLanguage() {
    document.documentElement.lang = language;
    document.title = t('title');
    for (const node of document.querySelectorAll('[data-copy]')) {
      node.textContent = t(node.dataset.copy);
    }
    for (const node of document.querySelectorAll('[data-aria]')) {
      node.setAttribute('aria-label', t(node.dataset.aria));
    }
    element('directory-picker').hidden = !folderSupported;
    element('directory-fallback').textContent = t(folderSupported ? 'folderPicker' : 'folderUnavailable');
    refreshReceiptArchive();
  }

  function download(content, name, type) {
    const previous = downloadUrls.get(name);
    if (previous) URL.revokeObjectURL(previous);
    const url = URL.createObjectURL(new Blob([content], {type}));
    downloadUrls.set(name, url);
    const anchor = document.createElement('a');
    anchor.hidden = true;
    anchor.href = url;
    anchor.download = name;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => {
      if (downloadUrls.get(name) !== url) return;
      downloadUrls.delete(name);
      URL.revokeObjectURL(url);
    }, 5_000);
  }

  listenToPicker(rulesPick, files => chooseFile('rules', files));
  listenToPicker(submissionPick, files => chooseFile('zip', files));
  listenToPicker(directoryPick, chooseDirectory);
  listenToDrop(element('rules-drop'), 'rules');
  listenToDrop(element('zip-drop'), 'zip');
  for (const type of ['dragover', 'drop']) {
    window.addEventListener(type, event => {
      if (hasFiles(event.dataTransfer)) event.preventDefault();
    });
  }

  element('editor-link').addEventListener('click', event => {
    event.preventDefault();
    const editor = element('rules-editor');
    editor.open = true;
    editor.querySelector('summary').focus();
  });
  if (location.hash === '#rules-editor') element('rules-editor').open = true;
  element('language').addEventListener('change', event => {
    if (event.target.value === 'zh-CN' || event.target.value === 'en') language = event.target.value;
    applyLanguage();
    if (report.dataset.state === 'cancelled') {
      refreshSelections();
      showState('cancelled', 'cancelled', t('cancelledDetail'));
    } else void inspect();
  });

  element('rules-form').addEventListener('input', () => markDraftChanged('form'));
  element('rules-form').addEventListener('submit', event => {
    event.preventDefault();
    applyDraft('form');
  });
  element('rules-json').addEventListener('input', () => markDraftChanged('json'));
  element('apply-json').addEventListener('click', () => applyDraft('json'));
  element('apply-preset').addEventListener('click', () => {
    const key = element('rules-preset').value;
    if (!Object.hasOwn(SubmitRules.presets, key)) return;
    const rules = SubmitRules.validateRules(SubmitRules.presets[key], language);
    activateRules(rules, key);
  });
  element('revert-draft').addEventListener('click', () => {
    resetEditor();
    void inspect();
    element('rules-preset').focus();
  });
  element('export-rules').addEventListener('click', () => {
    if (activeRules && !draftSource) download(serializeRules(activeRules), 'submitcheck-rules.json', 'application/json');
  });

  cancelButton.addEventListener('click', () => {
    beginChange();
    showState('cancelled', 'cancelled', t('cancelledDetail'));
    element('retry-check').focus();
  });
  element('retry-check').addEventListener('click', () => {
    void inspect();
    if (report.dataset.state === 'running') cancelButton.focus();
    else report.focus();
  });
  element('show-more').addEventListener('click', () => showMore(true));
  element('receipt-json').addEventListener('click', () => {
    if (receipt) download(JSON.stringify(receipt, null, 2) + '\n', 'submitcheck-receipt.json', 'application/json');
  });
  element('receipt-text').addEventListener('click', () => {
    if (receipt) download(SubmitReceipt.toText(receipt), 'submitcheck-receipt.txt', 'text/plain;charset=utf-8');
  });
  element('receipt-csv').addEventListener('click', () => {
    if (receipt) download(SubmitReceipt.toCsv(receipt), 'submitcheck-receipt.csv', 'text/csv;charset=utf-8');
  });
  element('receipt-fixes').addEventListener('click', () => {
    if (receipt) download(SubmitReceipt.repairText(receipt), 'submitcheck-fixes.txt', 'text/plain;charset=utf-8');
  });
  element('receipt-ics').addEventListener('click', () => {
    if (!receipt) return;
    const value = element('receipt-due').value;
    const due = value ? new Date(value) : null;
    if (!due || !Number.isFinite(due.getTime())) {
      element('receipt-note').textContent = t('receiptDueRequired');
      element('receipt-due').focus();
      return;
    }
    try {
      download(SubmitReceipt.toIcs(receipt, due.toISOString()), 'submitcheck-reminder.ics',
        'text/calendar;charset=utf-8');
    } catch {
      element('receipt-note').textContent = t('receiptDueRequired');
      element('receipt-due').focus();
    }
  });
  element('receipt-backup-export').addEventListener('click', () => {
    if (!receiptArchive.length) return;
    download(SubmitReceipt.serializeBackup(receiptArchive), 'submitcheck-receipt-backup.json', 'application/json');
  });
  element('receipt-backup-item').addEventListener('click', () => {
    const index = Number(element('receipt-backup-selected').value);
    const selected = receiptArchive[index];
    if (selected) {
      download(JSON.stringify(selected, null, 2) + '\n',
        'submitcheck-receipt-' + (index + 1) + '.json', 'application/json');
    }
  });
  element('receipt-backup-clear').addEventListener('click', () => {
    receiptArchive = [];
    refreshReceiptArchive(null);
    element('receipt-backup-import').focus();
  });
  element('receipt-backup-import').addEventListener('click', () => {
    element('receipt-backup-file').click();
  });
  element('receipt-backup-file').addEventListener('change', async event => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    try {
      if (file.size > SubmitReceipt.BACKUP_LIMITS.maxBytes) throw new Error('size');
      const text = decoder.decode(await file.arrayBuffer());
      let raw;
      try {
        raw = JSON.parse(text);
      } catch {
        throw new Error('json');
      }
      const backup = SubmitReceipt.validateBackup(raw);
      if (!addReceiptsToArchive(backup.receipts)) {
        refreshReceiptArchive({key: 'receiptBackupFull'});
        return;
      }
      refreshReceiptArchive({key: 'receiptBackupLoaded', values: [backup.receipts.length]});
    } catch {
      refreshReceiptArchive({key: 'receiptBackupInvalid'});
    }
  });
  element('clear').addEventListener('click', () => {
    for (const key of Object.keys(fileSelection)) fileSelection[key] = null;
    for (const picker of [rulesPick, submissionPick, directoryPick]) picker.value = '';
    activeRules = undefined;
    resetEditor();
    void inspect();
    rulesPick.focus();
  });

  applyLanguage();
  setEditors(defaultDraft);
  refreshSelections();
  const template = new Blob([serializeRules(SubmitRules.template)], {type: 'application/json'});
  element('template-download').href = URL.createObjectURL(template);
})();
