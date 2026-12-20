(function (root) {
  "use strict";

  const { LIMITS, pathComponentIssue } = typeof module === "object" && module.exports
    ? require("./zip.js") : root.SubmitZip;

  function freezeRule(rule) {
    for (const value of Object.values(rule)) {
      if (Array.isArray(value)) Object.freeze(value);
    }
    return Object.freeze(rule);
  }

  const template = freezeRule({
    version: 1,
    requiredFiles: ["report.pdf", "declaration.pdf"],
    allowedExtensions: [".pdf", ".txt"],
    maxFileBytes: 10485760,
    maxZipBytes: 20971520,
    topLevel: "root"
  });

  const presets = Object.freeze({
    coursework: freezeRule({
      version: 2,
      requiredPatterns: ["report.pdf", "declaration.pdf"],
      optionalPatterns: ["notes.txt"],
      forbiddenPatterns: ["draft-*.pdf"],
      allowedExtensions: [".pdf", ".txt"],
      maxFileBytes: 10485760,
      maxZipBytes: 20971520,
      maxTotalBytes: 20971520,
      maxFiles: 20,
      maxDepth: 1,
      topLevel: "root"
    }),
    competition: freezeRule({
      version: 2,
      requiredPatterns: ["submission.pdf", "declaration.pdf"],
      optionalPatterns: ["supporting/**/*.pdf", "supporting/**/*.txt"],
      forbiddenPatterns: ["**/.DS_Store", "**/Thumbs.db", "**/draft-*"],
      allowedExtensions: [".pdf", ".txt"],
      maxFileBytes: 16777216,
      maxZipBytes: 33554432,
      maxTotalBytes: 50331648,
      maxFiles: 40,
      maxDepth: 4,
      topLevel: "single-folder"
    }),
    portfolio: freezeRule({
      version: 2,
      requiredPatterns: ["portfolio.pdf"],
      optionalPatterns: ["README.txt", "projects/**/*.pdf", "projects/**/*.png", "projects/**/*.jpg"],
      forbiddenPatterns: ["**/.DS_Store", "**/Thumbs.db", "**/draft-*"],
      allowedExtensions: [".pdf", ".txt", ".png", ".jpg", ".jpeg"],
      maxFileBytes: 16777216,
      maxZipBytes: 50331648,
      maxTotalBytes: 67108864,
      maxFiles: 80,
      maxDepth: 6,
      topLevel: "any"
    })
  });

  const v1Fields = Object.keys(template);
  const v2Fields = Object.keys(presets.coursework);
  const patternFields = ["requiredPatterns", "optionalPatterns", "forbiddenPatterns"];
  const topLevels = ["root", "single-folder", "any"];
  const maxRequiredFiles = 256;
  const maxExtensions = 64;
  const maxExtensionLength = 32;
  const maxPatterns = 64;
  const maxPatternLength = 256;
  const maxEntries = 1000;
  const maxDepth = LIMITS.maxPathDepth;
  const maxPathBytes = LIMITS.maxNameBytes;
  const pathEncoder = new TextEncoder();
  const wildcard = /[*?]/u;

  function translator(lang) {
    return /^en(?:-|$)/i.test(lang) ? (_zh, en) => en : (zh) => zh;
  }

  function validateRules(raw, lang = "zh-CN") {
    const t = translator(lang);
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
      throw new Error(t("规则文件须包含一个 JSON 对象。请下载模板并编辑。",
        "Rules must be a JSON object. Edit a rule template and try again."));
    }
    if (raw.version !== 1 && raw.version !== 2) {
      throw new Error(t("请将 version 设为数字 1 或 2。", "Set version to the number 1 or 2."));
    }

    const isV2 = raw.version === 2;
    const fields = isV2 ? v2Fields : v1Fields;
    const extra = Object.keys(raw).find((key) => !fields.includes(key));
    if (extra !== undefined) {
      throw new Error(t("规则含有未知字段 “" + extra + "”。请按模板核对字段名。",
        "Unknown rule field “" + extra + "”. Check the field names in the template."));
    }
    const missing = fields.find((field) => !Object.prototype.hasOwnProperty.call(raw, field));
    if (missing) {
      throw new Error(t("规则缺少字段 " + missing + "。请参考模板填写。",
        "The rules are missing " + missing + ". Use the template to supply it."));
    }
    if (!topLevels.includes(raw.topLevel)) {
      throw new Error(t("请将 topLevel 设为 root、single-folder 或 any。",
        "Set topLevel to root, single-folder, or any."));
    }

    const requiredPaths = isV2 ? validatePatterns(raw, t) : validateRequiredFiles(raw, t);
    const extensions = validateExtensions(raw.allowedExtensions, t);
    validateRequiredExtensions(requiredPaths, extensions, isV2 ? "requiredPatterns" : "requiredFiles", t);
    validateLimit(raw, "maxFileBytes", Number.MAX_SAFE_INTEGER, true, t);
    validateLimit(raw, "maxZipBytes", Number.MAX_SAFE_INTEGER, true, t);
    if (isV2) {
      validateLimit(raw, "maxTotalBytes", Number.MAX_SAFE_INTEGER, true, t);
      validateLimit(raw, "maxFiles", maxEntries, false, t);
      validateLimit(raw, "maxDepth", maxDepth, false, t);
    }

    return Object.fromEntries(fields.map((field) => {
      const value = raw[field];
      return [field, Array.isArray(value) ? [...value] : value];
    }));
  }

  function validateLimit(raw, field, maximum, bytes, t) {
    if (Number.isSafeInteger(raw[field]) && raw[field] > 0 && raw[field] <= maximum) return;
    if (bytes) {
      throw new Error(t("请将 " + field + " 设为大于 0 的安全整数，单位为字节。",
        "Set " + field + " to a positive safe integer in bytes."));
    }
    throw new Error(t("请将 " + field + " 设为 1 至 " + maximum + " 的整数。",
      "Set " + field + " to an integer from 1 through " + maximum + "."));
  }

  function validateRequiredFiles({ requiredFiles, topLevel }, t) {
    if (!Array.isArray(requiredFiles)) {
      throw new Error(t("请将 requiredFiles 设为文件名数组。没有必需文件时可填 []。",
        "Set requiredFiles to an array of filenames. Use [] if none are required."));
    }
    if (requiredFiles.length > maxRequiredFiles) {
      throw new Error(t("requiredFiles 最多可填 " + maxRequiredFiles + " 个路径。请减少必需文件项。",
        "requiredFiles allows up to " + maxRequiredFiles + " paths. Remove some paths."));
    }
    const field = "requiredFiles";
    const invalidPath = t("请在 " + field + " 中填写有效的相对文件路径。请用 / 分隔，最多 " +
      maxDepth + " 层、" + maxPathBytes + " 字节。",
      "Use portable relative file paths separated by / in " + field + ", with at most " +
      maxDepth + " components and " + maxPathBytes + " bytes.");
    const names = new Set();
    for (const name of requiredFiles) {
      if (typeof name !== "string" || name.length > maxPathBytes || pathEncoder.encode(name).length > maxPathBytes) {
        throw rulePathError(field, invalidPath);
      }
      const parts = name.split("/");
      if (parts.length > maxDepth) throw rulePathError(field, invalidPath);
      requirePortableRuleComponents(parts, field, invalidPath, t);
      if (topLevel === "root" && parts.length > 1) {
        throw rulePathError(field, t("topLevel 为 root 时，请在 requiredFiles 中填写不带目录的文件名。",
          "Use filenames without directories in requiredFiles when topLevel is root."));
      }
      if (names.has(name)) {
        throw new Error(t("请删除 requiredFiles 中重复的文件名或路径。",
          "Remove duplicate filenames or paths in requiredFiles."));
      }
      names.add(name);
    }
    return requiredFiles;
  }

  function validatePatterns(raw, t) {
    for (const field of patternFields) {
      const values = raw[field];
      if (!Array.isArray(values) || values.length > maxPatterns) {
        throw new Error(t(field + " 须为最多含 " + maxPatterns + " 项的数组。无规则可填 []。",
          field + " must be an array of up to " + maxPatterns + " patterns. Use [] for an empty list."));
      }
      const invalidPath = t(field + " 须填写最长 " + maxPatternLength + " 字符的安全相对路径或通配路径。" +
        "请用 / 分隔，root 不允许目录，** 须独占一层。",
        field + " requires safe relative paths or globs up to " + maxPatternLength + " characters. " +
        "Use / as the separator, omit directories in root mode, and put ** in its own component.");
      const seen = new Set();
      for (const pattern of values) {
        if (typeof pattern !== "string" || pattern.length > maxPatternLength * 2 ||
            Array.from(pattern).length > maxPatternLength) {
          throw rulePathError(field, invalidPath);
        }
        const parts = pattern.split("/");
        if (parts.length > maxDepth || (raw.topLevel === "root" && parts.length !== 1) ||
            parts.some((part) => part.includes("**") && part !== "**")) {
          throw rulePathError(field, invalidPath);
        }
        requirePortableRuleComponents(parts, field, invalidPath, t, { allowWildcards: true });
        if (seen.has(pattern)) {
          throw new Error(t("请删除 " + field + " 中重复的 “" + pattern + "”。",
            "Remove the duplicate “" + pattern + "” in " + field + "."));
        }
        seen.add(pattern);
      }
    }
    const forbidden = new Set(raw.forbiddenPatterns);
    const contradiction = raw.requiredPatterns.find((pattern) => forbidden.has(pattern));
    if (contradiction) {
      throw new Error(t("requiredPatterns 中的 “" + contradiction + "” 同时出现在 forbiddenPatterns 中。请保留一项。",
        "requiredPatterns lists “" + contradiction + "” in forbiddenPatterns as well. Keep one of the two."));
    }
    return raw.requiredPatterns.filter((pattern) => !wildcard.test(pattern));
  }

  function rulePathError(field, message) {
    return Object.assign(new Error(message), { field });
  }

  function requirePortableRuleComponents(parts, field, invalidPath, t, options) {
    for (const part of parts) {
      const issue = pathComponentIssue(part, options);
      if (issue === "reservedName") {
        throw rulePathError(field, t("“" + part + "” 使用了 Windows 保留名称。请在 " + field + " 中更改这个文件或目录名。",
          "“" + part + "” uses a Windows reserved name. Choose a different file or folder name in " + field + "."));
      }
      if (issue) throw rulePathError(field, invalidPath);
    }
  }

  function validateExtensions(extensions, t) {
    if (!Array.isArray(extensions) || extensions.length === 0) {
      throw new Error(t("请在 allowedExtensions 数组中填写至少一个允许的扩展名，例如 .pdf。",
        "Supply at least one suffix such as .pdf in allowedExtensions."));
    }
    if (extensions.length > maxExtensions) {
      throw new Error(t("allowedExtensions 最多可填 " + maxExtensions + " 项。请减少扩展名。",
        "allowedExtensions allows up to " + maxExtensions + " suffixes. Remove some suffixes."));
    }
    const seen = new Set();
    for (const extension of extensions) {
      if (typeof extension !== "string" || !/^\.[^./\s]+$/u.test(extension) || pathComponentIssue(extension)) {
        throw rulePathError("allowedExtensions", t(
          "请在 allowedExtensions 中填写可用于文件名的单个扩展名，例如 .pdf。请勿使用通配符。",
          "Use a single portable filename suffix such as .pdf in allowedExtensions. Omit wildcards."));
      }
      if (Array.from(extension).length > maxExtensionLength) {
        throw new Error(t("allowedExtensions 的每项最多可填 " + maxExtensionLength + " 个字符，包括开头的点。",
          "Each item in allowedExtensions can contain up to " + maxExtensionLength + " characters, including the dot."));
      }
      const key = extension.toLowerCase();
      if (seen.has(key)) {
        throw new Error(t("请删除 allowedExtensions 中重复的扩展名。扩展名不区分大小写。",
          "Remove duplicate suffixes in allowedExtensions. Suffix matching ignores case."));
      }
      seen.add(key);
    }
    return seen;
  }

  function validateRequiredExtensions(paths, extensions, field, t) {
    for (const name of paths) {
      const extension = extensionFor(name);
      if (extension === "") {
        throw new Error(t("请在 " + field + " 中为 “" + name + "” 指定带允许扩展名的文件名。",
          "Give “" + name + "” in " + field + " an allowed filename suffix."));
      }
      if (!extensions.has(extension)) {
        throw new Error(t(field + " 中的 “" + name + "” 使用了 " + extension +
          "。请将该扩展名加入 allowedExtensions，或修改必需文件名。",
        field + " uses the suffix " + extension + " for “" + name +
          "”. Add the suffix to allowedExtensions or change the required path."));
      }
    }
  }

  const codeTitles = {
    "zip-size": ["ZIP 大小", "ZIP size"],
    "top-level": ["顶层目录", "Top-level directory"],
    "required-file": ["必需文件", "Required file"],
    "required-pattern": ["必需模式", "Required pattern"],
    "optional-pattern": ["可选模式", "Optional pattern"],
    "forbidden-pattern": ["禁止模式", "Forbidden pattern"],
    "extension": ["扩展名", "File extension"],
    "file-size": ["单文件大小", "Individual file size"],
    "total-size": ["文件总大小", "Total file size"],
    "file-count": ["文件数量", "File count"],
    "path-depth": ["路径深度", "Path depth"],
    "path-safety": ["路径安全性", "Path safety"],
    "duplicate-path": ["重复路径", "Duplicate path"],
    "case-collision": ["路径大小写或 Unicode 冲突", "Case or Unicode path collision"],
    "path-collision": ["文件与目录路径冲突", "File and directory path collision"],
    "resource-limit": ["检查资源上限", "Inspection resource limit"],
    "metadata": ["条目元数据", "Entry metadata"],
    "content-integrity": ["文件内容与完整性", "File contents and integrity"]
  };

  const v2PatternGroups = [
    ["requiredPatterns", "required-pattern"],
    ["optionalPatterns", "optional-pattern"],
    ["forbiddenPatterns", "forbidden-pattern"]
  ];
  const maxGlobSteps = 2000000;
  const statusOrder = { fail: 0, unchecked: 1, pass: 2 };

  class GlobWorkLimit extends Error {}

  function compareText(left, right) {
    if (left < right) return -1;
    return left === right ? 0 : 1;
  }

  function evaluate(rules, metadata, lang = "zh-CN") {
    const t = translator(lang);
    const row = (status, code, detail, fix = "") => ({ status, title: t(...codeTitles[code]), detail, fix, code });
    const fromDirectory = metadata?.source === "directory";
    const display = { t, row, fromDirectory };
    const isV2 = rules.version === 2;
    const finish = (rows) => isV2 ? rows.sort((left, right) =>
      statusOrder[left.status] - statusOrder[right.status] || compareText(left.code, right.code)) : rows;
    const zip = checkZipSize(rules.maxZipBytes, metadata?.archiveSize, display);
    const content = contentRow(display);
    const skip = (issues, reason, fix) => finish([
      zip, ...issues, ...skippedChecks(rules, reason, fix, display), content
    ]);

    if (zip.status === "fail") {
      return skip([], t("ZIP 超出规则上限，已跳过此项。", "Skipped because the ZIP exceeds the rule limit."), zip.fix);
    }
    const entries = metadata?.entries;
    if (!Array.isArray(entries)) {
      const detail = t("缺少可用的条目清单。", "A usable entry list is unavailable.");
      const fix = t("请重新选择 ZIP 或目录。", "Select the ZIP or folder again.");
      return skip([row("unchecked", "metadata", detail, fix)], detail, fix);
    }
    if (entries.length > maxEntries) {
      const detail = t("条目数超过 " + maxEntries + " 项检查上限。", "The input exceeds the " + maxEntries + "-entry inspection limit.");
      const fix = t("请减少文件与目录数量，重新选择提交。", "Reduce the number of files and folders, then select the submission again.");
      return skip([row("fail", "resource-limit", detail, fix)], detail, fix);
    }

    const { paths, issues } = inspectPaths(entries, isV2, display);
    if (issues.length) {
      return skip(issues, t("路径异常，已跳过条目规则。", "Entry rules were skipped because some paths are ambiguous or unsafe."),
        t("请修正列出的路径后重新选择。", "Correct the listed paths and select the submission again."));
    }

    const files = paths.filter((entry) => !entry.directory);
    const { result: top, prefix } = checkTopLevel(rules.topLevel, paths, files, display);
    let patternRows;
    try {
      patternRows = isV2 ? checkPatterns(rules, files, prefix, display) : checkRequired(rules.requiredFiles, files, prefix, display);
    } catch (error) {
      if (!(error instanceof GlobWorkLimit)) throw error;
      const detail = t("通配路径匹配已达到检查资源上限。", "Glob matching reached the inspection work limit.");
      const fix = t("请增加具体的文件名或目录前缀，或减少通配模式数量。",
        "Use more specific filenames or directory prefixes, or reduce the number of wildcard patterns.");
      return skip([row("fail", "resource-limit", detail, fix)], detail, fix);
    }

    const results = [
      zip, top, ...patternRows,
      ...checkExtensions(rules.allowedExtensions, files, display),
      ...checkFileSizes(rules.maxFileBytes, files, display)
    ];
    if (isV2 || fromDirectory) {
      results.push(row("pass", "path-safety",
        t("已列出的路径无重复、大小写或 Unicode 冲突，也无文件与目录冲突。",
          "The listed paths have no duplicates, case or Unicode collisions, or file and directory conflicts.")));
    }
    if (isV2) {
      results.push(checkTotalSize(rules.maxTotalBytes, files, display),
        checkFileCount(rules.maxFiles, files.length, display),
        ...checkDepth(rules.maxDepth, paths, prefix, display));
    }
    return finish([...results, content]);
  }

  function checkZipSize(limit, size, { row, t, fromDirectory }) {
    if (fromDirectory) {
      return row("unchecked", "zip-size",
        t("所选目录没有 ZIP 大小可供检查。", "A folder selection has no ZIP size to check."),
        t("如需此项结论，请选择打包后的 ZIP。", "Select a packaged ZIP to check this limit."));
    }
    if (!validSize(size)) {
      return row("unchecked", "zip-size", t("缺少可用的 ZIP 大小。", "The ZIP size is unavailable."),
        t("请重新选择 ZIP。", "Select the ZIP again."));
    }
    const detail = t(size + " 字节，规则上限为 " + limit + " 字节。",
      size + " bytes. The rule limit is " + limit + " bytes.");
    return size <= limit ? row("pass", "zip-size", detail) : row("fail", "zip-size", detail,
      t("减小 ZIP 到 " + limit + " 字节以内，再重新选择。",
        "Reduce the ZIP to at most " + limit + " bytes and select it again."));
  }

  function skippedChecks(rules, reason, fix, display) {
    const codes = ["top-level"];
    const matchRows = rules.version === 2
      ? v2PatternGroups.flatMap(([field, code]) => rules[field].map((pattern) => [code, pattern]))
      : rules.requiredFiles.map((name) => ["required-file", name]);
    codes.push("extension", "file-size");
    if (rules.version === 2) codes.push("total-size", "file-count", "path-depth");
    return [
      ...codes.map((code) => display.row("unchecked", code, reason, fix)),
      ...matchRows.map(([code, name]) => display.row("unchecked", code, "“" + name + "”。 " + reason, fix))
    ];
  }

  function inspectPaths(entries, sorted, { row, t }) {
    const paths = [];
    const issues = [];
    const root = new Map();
    const fix = t("请修正源文件或目录名称，再重新选择提交。",
      "Correct the name in the source files or folders and select the submission again.");
    for (const entry of entries) {
      const name = entry?.name;
      const directory = entry?.directory;
      const parts = pathComponents(entry);
      if (!parts) {
        const example = typeof name === "string"
          ? " “" + name.slice(0, 120).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "�")
            + (name.length > 120 ? "…" : "") + "”"
          : "";
        issues.push(row("fail", "path-safety",
          t("条目路径无效或超出支持范围" + example + "。", "An entry path is unsafe, missing or outside format limits" + example + "."), fix));
        continue;
      }
      paths.push({ name, directory, size: entry.size, parts });
    }
    if (sorted) {
      paths.sort((left, right) => compareText(left.name, right.name) || Number(left.directory) - Number(right.directory));
      issues.sort((left, right) => compareText(left.detail, right.detail));
    }
    const seenConflicts = new Set();
    for (const path of paths) {
      const conflict = registerPath(root, path);
      if (!conflict) continue;
      const { code, existing } = conflict;
      const subject = "“" + path.name + "”";
      const pair = subject + " / “" + existing + "”";
      const detail = code === "duplicate-path" ? t(subject + " 出现不止一次。", subject + " occurs more than once.")
        : t("路径冲突 " + pair + "。", "Conflicting paths " + pair + ".");
      if (!seenConflicts.has(detail)) {
        seenConflicts.add(detail);
        issues.push(row("fail", code, detail, fix));
      }
    }
    return { paths, issues };
  }

  function pathComponents(entry) {
    const name = entry?.name;
    if (typeof name !== "string" || typeof entry.directory !== "boolean" || name.length > maxPathBytes ||
        pathEncoder.encode(name).length > maxPathBytes) {
      return null;
    }
    const path = entry.directory && name.endsWith("/") ? name.slice(0, -1) : name;
    const parts = path.split("/");
    return parts.length <= maxDepth && parts.every((part) => !pathComponentIssue(part)) ? parts : null;
  }

  function registerPath(root, { parts, directory }) {
    let siblings = root;
    for (const [index, part] of parts.entries()) {
      const final = index === parts.length - 1;
      const isDirectory = !final || directory;
      const key = part.toLowerCase().toUpperCase().normalize("NFC");
      let node = siblings.get(key);
      if (!node) {
        node = { name: part, children: isDirectory ? new Map() : null, explicit: false };
        siblings.set(key, node);
      }
      let code;
      if (node.name !== part) code = "case-collision";
      else if (Boolean(node.children) !== isDirectory) code = "path-collision";
      else if (final && node.explicit) code = "duplicate-path";
      if (code) return { code, existing: [...parts.slice(0, index), node.name].join("/") };
      if (final) node.explicit = true;
      siblings = node.children;
    }
    return null;
  }

  function checkTopLevel(policy, entries, files, { row, t, fromDirectory }) {
    const code = "top-level";
    if (policy === "any") {
      return { result: row("pass", code,
        t("允许任意目录结构。模式从所选档案或目录的根目录起算。",
          "Any folder structure is allowed. Patterns start from the selected archive or folder root.")), prefix: "" };
    }
    if (policy === "root") {
      const nested = entries.find(({ directory, parts }) => directory || parts.length > 1);
      if (nested) {
        const fix = fromDirectory ? t("将文件直接放入所选目录，移除子目录。", "Put files directly in the selected folder and remove subfolders.")
          : t("将文件直接放入 ZIP 根目录，移除目录条目。", "Put files directly in the ZIP root and remove directory entries.");
        return { result: row("fail", code, t("“" + nested.name + "” 使用了目录。",
          "“" + nested.name + "” uses a subfolder."), fix), prefix: "" };
      }
      return { result: row("pass", code, t("文件直接放在所选内容的根目录。", "Files are directly in the selected root.")), prefix: "" };
    }

    const wrapperFix = t("请将所有条目放入同一个顶层子目录，再重新选择。",
      "Put all entries in a single top-level child folder and select the submission again.");
    const topFile = files.find(({ parts }) => parts.length === 1);
    if (topFile) {
      return { result: row("fail", code, t("根目录中有文件 “" + topFile.name + "”。",
        "The root contains the file “" + topFile.name + "”."), wrapperFix), prefix: null };
    }
    const roots = new Set(entries.map(({ parts }) => parts[0]));
    if (roots.size !== 1) {
      const examples = [...roots].slice(0, 5).join(t("、", ", "));
      const detail = roots.size === 0 ? t("没有顶层目录。", "There is no top-level folder.")
        : t("找到 " + roots.size + " 个顶层目录（" + examples + "）。",
          "Found " + roots.size + " top-level folders (" + examples + ").");
      return { result: row("fail", code, detail, wrapperFix), prefix: null };
    }
    const [wrapper] = roots;
    return { result: row("pass", code, t("唯一顶层目录为 “" + wrapper + "/”。",
      "The only top-level folder is “" + wrapper + "/”.")), prefix: wrapper + "/" };
  }

  function missingWrapper(code, name, { row, t }) {
    return row("unchecked", code,
      t("无法确定 “" + name + "” 使用的顶层目录。", "The top-level folder for “" + name + "” is ambiguous."),
      t("修正顶层目录后重新选择。", "Correct the top-level folder and select the submission again."));
  }

  function checkRequired(requiredFiles, files, prefix, display) {
    const { row, t } = display;
    const code = "required-file";
    if (prefix === null) return requiredFiles.map((name) => missingWrapper(code, name, display));
    const names = new Set(files.map(({ name }) => name));
    return requiredFiles.map((name) => {
      const path = prefix + name;
      if (names.has(path)) {
        return row("pass", code, t("已找到 “" + path + "”。", "Found “" + path + "”."));
      }
      return row("fail", code, t("缺少 “" + path + "”。", "Missing “" + path + "”."),
        t("加入 “" + path + "”，核对完整路径、文件名及大小写。",
          "Add “" + path + "” and verify the full path, filename and case."));
    });
  }

  function checkPatterns(rules, files, prefix, display) {
    if (prefix === null) {
      return v2PatternGroups.flatMap(([field, code]) => rules[field].map((pattern) => missingWrapper(code, pattern, display)));
    }
    const names = new Set(files.map(({ name }) => name));
    const hasGlob = v2PatternGroups.some(([field]) => rules[field].some((pattern) => wildcard.test(pattern)));
    const relative = hasGlob ? files.map(({ name, parts }) => ({
      name, parts: parts.slice(prefix ? 1 : 0).map((text) => ({ text }))
    })) : [];
    let steps = 0;
    function spend() {
      if (++steps > maxGlobSteps) throw new GlobWorkLimit();
    }
    return v2PatternGroups.flatMap(([field, code]) => [...rules[field]].sort(compareText).map((pattern) => {
      const target = prefix + pattern;
      if (!wildcard.test(pattern)) return patternRow(code, target, names.has(target) ? [target] : [], display);
      const compiled = pattern.split("/").map((text) =>
        text === "**" ? null : { text, tokens: wildcard.test(text) ? Array.from(text) : null });
      const matches = relative.filter(({ parts }) => matchPath(compiled, parts, spend)).map(({ name }) => name);
      return patternRow(code, target, matches, display);
    }));
  }

  // Always advance or consume a component with the most recent globstar.
  // Segment wildcards use the same technique and share the deterministic work limit.
  function matchPath(pattern, path, spend) {
    let part = 0;
    let item = 0;
    let globstar = -1;
    let consumed = 0;
    while (item < path.length) {
      spend();
      const component = pattern[part];
      if (component === null) {
        if (part === pattern.length - 1) return true;
        globstar = part++;
        consumed = item;
      } else if (component && matchComponent(component, path[item], spend)) {
        part++;
        item++;
      } else if (globstar >= 0) {
        part = globstar + 1;
        item = ++consumed;
      } else {
        return false;
      }
    }
    while (pattern[part] === null) part++;
    return part === pattern.length;
  }

  function matchComponent({ text, tokens }, component, spend) {
    if (!tokens) return text === component.text;
    if (text === "*") return true;
    const chars = component.chars ??= Array.from(component.text);
    let token = 0;
    let char = 0;
    let star = -1;
    let consumed = 0;
    while (char < chars.length) {
      spend();
      if (tokens[token] === "?" || tokens[token] === chars[char]) {
        token++;
        char++;
      } else if (tokens[token] === "*") {
        star = token++;
        consumed = char;
      } else if (star >= 0) {
        token = star + 1;
        char = ++consumed;
      } else {
        return false;
      }
    }
    while (tokens[token] === "*") token++;
    return token === tokens.length;
  }

  function patternRow(code, pattern, matches, { row, t }) {
    if (!matches.length) {
      if (code === "required-pattern") {
        return row("fail", code, t("缺少匹配 “" + pattern + "” 的文件。", "No file matches “" + pattern + "”."),
          t("加入符合 “" + pattern + "” 的文件，核对路径及大小写。",
            "Add a file that matches “" + pattern + "” and check its path and case."));
      }
      return row("pass", code, t("没有文件匹配 “" + pattern + "”。", "No file matches “" + pattern + "”."));
    }
    const examples = matches.slice(0, 3).map((name) => "“" + name + "”").join(t("、", ", "));
    const detail = t(matches.length + " 个文件匹配 “" + pattern + "”。示例为 " + examples + "。",
      matches.length + " file(s) match “" + pattern + "”. Examples include " + examples + ".");
    return code === "forbidden-pattern" ? row("fail", code, detail,
      t("从提交中移除匹配 “" + pattern + "” 的文件。", "Remove files matching “" + pattern + "” from the submission."))
      : row("pass", code, detail);
  }

  function extensionFor(name) {
    const base = name.slice(name.lastIndexOf("/") + 1);
    const dot = base.lastIndexOf(".");
    return dot > 0 && dot < base.length - 1 ? base.slice(dot).toLowerCase() : "";
  }

  function checkExtensions(allowedExtensions, files, { row, t }) {
    const allowed = new Set(allowedExtensions.map((extension) => extension.toLowerCase()));
    const invalid = files.filter(({ name }) => !allowed.has(extensionFor(name)));
    const display = allowedExtensions.slice(0, 6).join(t("、", ", "));
    const description = allowedExtensions.length <= 6 ? display
      : t(display + " 等 " + allowedExtensions.length + " 项", display + " among " + allowedExtensions.length + " suffixes");
    if (!invalid.length) {
      return [row("pass", "extension", t(files.length + " 个文件符合允许的扩展名（" + description + "）。",
        files.length + " file(s) have allowed extensions (" + description + ")."))];
    }
    return invalid.map(({ name }) => row("fail", "extension",
      t("“" + name + "” 的扩展名不在允许列表中。", "“" + name + "” has an extension outside the allowed list."),
      t("替换或移除该文件。允许的扩展名为 " + description + "。",
        "Replace or remove the file. The allowed extensions include " + description + ".")));
  }

  function validSize(size) {
    return Number.isSafeInteger(size) && size >= 0;
  }

  function checkFileSizes(limit, files, { row, t, fromDirectory }) {
    const source = fromDirectory ? t("浏览器报告的", "browser-reported ") : t("ZIP 声明的", "ZIP-declared ");
    const issues = [];
    for (const { name, size } of files) {
      if (!validSize(size)) {
        issues.push(row("unchecked", "file-size",
          t("“" + name + "” 缺少可用的文件大小。", "The size of “" + name + "” is unavailable."),
          t("请重新选择可读取的文件。", "Select a readable submission again.")));
      } else if (size > limit) {
        issues.push(row("fail", "file-size",
          t("“" + name + "” " + source + "大小为 " + size + " 字节，规则上限为 " + limit + " 字节。",
            "“" + name + "” has a " + source + "size of " + size + " bytes. The rule limit is " + limit + " bytes."),
          t("请将该文件减小到 " + limit + " 字节以内，再重新选择。",
            "Reduce this file to at most " + limit + " bytes and select the submission again.")));
      }
    }
    return issues.length ? issues : [row("pass", "file-size",
      t(files.length + " 个文件" + source + "大小均在 " + limit + " 字节以内。",
        files.length + " file(s) have " + source + "sizes within " + limit + " bytes."))];
  }

  function checkTotalSize(limit, files, { row, t, fromDirectory }) {
    let total = 0n;
    let unknown = 0;
    for (const { size } of files) {
      if (validSize(size)) total += BigInt(size);
      else unknown++;
    }
    const source = fromDirectory ? t("浏览器报告的", "browser-reported ") : t("ZIP 声明的", "ZIP-declared ");
    if (total > BigInt(limit)) {
      const qualifier = unknown ? t("已知文件的", "known ") : "";
      return row("fail", "total-size",
        t(qualifier + source + "总大小为 " + total + " 字节，规则上限为 " + limit + " 字节。",
          "The " + qualifier + source + "total is " + total + " bytes. The rule limit is " + limit + " bytes."),
        t("请移除多余文件或减小文件，总大小不得超过 " + limit + " 字节。",
          "Remove extra files or reduce file sizes to a combined total of at most " + limit + " bytes."));
    }
    if (unknown) {
      return row("unchecked", "total-size",
        t("有 " + unknown + " 个文件缺少可用大小，无法核对总大小。",
          unknown + " file(s) have unknown sizes. The total could not be checked."),
        t("请重新选择可读取的文件。", "Select a readable submission again."));
    }
    return row("pass", "total-size",
      t(source + "总大小为 " + total + " 字节，规则上限为 " + limit + " 字节。",
        "The " + source + "total is " + total + " bytes. The rule limit is " + limit + " bytes."));
  }

  function checkFileCount(limit, count, { row, t }) {
    const detail = t("共 " + count + " 个文件，规则上限为 " + limit + " 个。",
      count + " file(s). The rule limit is " + limit + ".");
    return count <= limit ? row("pass", "file-count", detail) : row("fail", "file-count", detail,
      t("请移除多余文件，保留最多 " + limit + " 个文件。",
        "Remove extra files and keep at most " + limit + " files."));
  }

  function checkDepth(limit, entries, prefix, { row, t }) {
    if (prefix === null) {
      return [row("unchecked", "path-depth",
        t("无法确定起算路径深度的顶层目录。", "The top-level folder used to count path depth is ambiguous."),
        t("请修正顶层目录后重新选择。", "Correct the top-level folder and select the submission again."))];
    }
    const issues = [];
    let deepest = 0;
    for (const { name, parts } of entries) {
      const depth = parts.length - (prefix ? 1 : 0);
      deepest = Math.max(deepest, depth);
      if (depth > limit) {
        issues.push(row("fail", "path-depth", t("“" + name + "” 有 " + depth + " 个路径片段，规则上限为 " + limit + "。",
          "“" + name + "” has " + depth + " path components. The rule limit is " + limit + "."),
          t("请将条目移到更浅的目录。", "Move this entry to a shallower folder.")));
      }
    }
    return issues.length ? issues : [row("pass", "path-depth",
      t("最深路径有 " + deepest + " 个片段，规则上限为 " + limit + "。",
        "The deepest path has " + deepest + " components. The rule limit is " + limit + "."))];
  }

  function contentRow({ row, t, fromDirectory }) {
    return row("unchecked", "content-integrity", fromDirectory
      ? t("检查仅使用浏览器提供的文件名和大小。空目录、浏览器未列出的文件及文件内容未检查。",
        "Checks use browser-reported filenames and sizes. Empty directories, files omitted by the browser and file contents remain unchecked.")
      : t("检查仅使用 ZIP 目录和元数据。文件内容、实际解压后的大小和 CRC 均未检查。",
        "Checks use ZIP directory records and metadata. File contents, actual decompressed sizes and CRC remain unchecked."));
  }

  const api = { template, presets, validateRules, evaluate };
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  } else {
    root.SubmitRules = api;
  }
}(globalThis));
