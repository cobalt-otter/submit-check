(() => {
  'use strict';

  const element = id => document.getElementById(id);
  const kinds = ['rules', 'zip'];
  const files = {rules: null, zip: null};
  const inputErrors = {rules: '', zip: ''};
  const labels = {pass: '通过', fail: '失败', unchecked: '未检查'};
  const maxRulesBytes = 64 * 1024;
  let generation = 0;
  let activeRead;

  function summary(state, title, detail) {
    element('summary').dataset.state = state;
    element('status-mark').textContent = {waiting: '…', pass: '✓', fail: '!', error: '!'}[state];
    element('status-title').textContent = title;
    element('status-detail').textContent = detail;
  }

  function addText(parent, tag, text, className) {
    const node = document.createElement(tag);
    node.className = className;
    node.textContent = text;
    parent.append(node);
    return node;
  }

  function displayRows(rows) {
    const fragment = document.createDocumentFragment();
    for (const row of rows) {
      const li = document.createElement('li');
      li.dataset.status = row.status;
      addText(li, 'span', labels[row.status], 'tag');
      const body = document.createElement('div');
      addText(body, 'h3', row.title, 'row-title');
      addText(body, 'p', row.detail, 'row-detail');
      if (row.fix) addText(body, 'p', row.fix, 'row-fix');
      li.append(body);
      fragment.append(li);
    }
    element('results').replaceChildren(fragment);
  }

  function refreshNames() {
    for (const kind of kinds) {
      element(kind + '-name').textContent = files[kind]?.name ||
        (kind === 'rules' ? '尚未选择 JSON' : '尚未选择 ZIP');
      element(kind + '-action').textContent = kind === 'rules'
        ? (files.rules ? '更换规则文件' : '选择规则文件')
        : (files.zip ? '更换 ZIP 文件' : '选择 ZIP 文件');
    }
    element('clear').disabled = !kinds.some(kind => files[kind] || inputErrors[kind]);
  }

  async function inspect() {
    activeRead?.abort();
    activeRead = new AbortController();
    const signal = activeRead.signal;
    const ticket = ++generation;
    const {rules: rulesFile, zip: archive} = files;
    refreshNames();
    element('results').replaceChildren();
    summary('waiting', '等待文件', '规则和 ZIP 就绪后会自动开始检查。');
    let source = '规则';
    try {
      if (inputErrors.rules || inputErrors.zip) throw new Error(inputErrors.rules || inputErrors.zip);
      if (!rulesFile) {
        if (archive) summary('waiting', '等待检查规则', '请选择与本次提交对应的 JSON 文件。');
        return;
      }
      if (rulesFile.size > maxRulesBytes) throw new Error('规则超过 64 KiB，请缩小规则文件。');
      let raw;
      try {
        const bytes = await rulesFile.arrayBuffer();
        raw = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes));
      } catch {
        throw new Error('规则须为有效的 UTF-8 JSON。请检查编码、引号及逗号，再重新选择。');
      }
      if (ticket !== generation) return;
      const rules = SubmitRules.validateRules(raw);
      if (!archive) {
        summary('waiting', '等待提交压缩包', '规则已载入，请选择准备提交的 ZIP。');
        return;
      }
      source = 'ZIP';
      summary('waiting', '正在检查', '正在本机核对 ZIP 目录与规则。');
      if (archive.size > SubmitZip.LIMITS.maxArchiveBytes) throw new Error('ZIP 超过 128 MiB 的读取上限。请缩小压缩包后重新选择。');
      const metadata = archive.size > rules.maxZipBytes
        ? {archiveSize: archive.size, entries: []}
        : await SubmitZip.readZip(archive, signal);
      if (ticket !== generation) return;
      const rows = SubmitRules.evaluate(rules, metadata);
      const failed = rows.filter(row => row.status === 'fail').length;
      const unchecked = rows.filter(row => row.status === 'unchecked').length;
      displayRows(rows);
      summary(failed ? 'fail' : 'pass', failed ? '需要修改' : '元数据检查通过',
        failed ? '有 ' + failed + ' 项未符合规则。请按下方提示调整后再检查。'
          : '已检查项均符合规则，另有 ' + unchecked + ' 项未检查。');
    } catch (error) {
      if (ticket !== generation) return;
      const reason = error instanceof Error ? error.message : '文件读取失败，请重新选择。';
      summary('error', '无法完成检查', reason);
      displayRows([{status: 'unchecked', title: '提交规则核对', detail: '本次未生成有效检查结果。',
        fix: source === 'ZIP' ? '请按错误提示重新打包，并重新选择 ZIP。' : '请修正规则或文件选择后重试。'}]);
    }
  }

  function select(kind, incoming) {
    const picked = [...incoming];
    if (picked.length === 0) return;
    files[kind] = picked.length === 1 ? picked[0] : null;
    inputErrors[kind] = picked.length === 1 ? '' :
      '每个区域一次只能选择一个文件。请重新选择' + (kind === 'zip' ? ' ZIP。' : ' JSON。');
    void inspect();
  }

  for (const kind of kinds) {
    const zone = element(kind + '-drop');
    const input = element(kind + '-file');
    input.addEventListener('change', () => select(kind, input.files));
    zone.addEventListener('dragover', event => {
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
      if (event.dataTransfer.files.length === 1) input.files = event.dataTransfer.files;
      else input.value = '';
      select(kind, event.dataTransfer.files);
    });
  }

  for (const type of ['dragover', 'drop']) {
    window.addEventListener(type, event => {
      if (event.dataTransfer?.types.includes('Files')) event.preventDefault();
    });
  }

  element('clear').addEventListener('click', () => {
    for (const kind of kinds) {
      files[kind] = null;
      inputErrors[kind] = '';
      element(kind + '-file').value = '';
    }
    void inspect();
    element('rules-file').focus();
  });

  // A generated download also works when the page is opened directly from disk.
  const template = new Blob([JSON.stringify(SubmitRules.template, null, 2) + '\n'],
    {type: 'application/json'});
  element('template-download').href = URL.createObjectURL(template);
})();
