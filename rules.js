(function (root) {
  "use strict";

  const template = Object.freeze({
    version: 1,
    requiredFiles: Object.freeze(["report.pdf", "declaration.pdf"]),
    allowedExtensions: Object.freeze([".pdf", ".txt"]),
    maxFileBytes: 10485760,
    maxZipBytes: 20971520,
    topLevel: "root"
  });

  const fields = new Set(Object.keys(template));
  const maxRequiredFiles = 256;
  const maxExtensions = 64;
  const maxExtensionLength = 32;

  function validateRules(raw) {
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
      throw new Error("规则文件须包含一个 JSON 对象。请下载模板并编辑。");
    }
    if (raw.version !== 1) {
      throw new Error("请将 version 设为数字 1。");
    }
    if (!["root", "single-folder", "any"].includes(raw.topLevel)) {
      throw new Error("请将 topLevel 设为 root、single-folder 或 any。");
    }

    const requiredFiles = validateRequiredFiles(raw.requiredFiles, raw.topLevel);
    const allowedExtensions = validateExtensions(raw.allowedExtensions, requiredFiles);
    for (const field of ["maxFileBytes", "maxZipBytes"]) {
      if (!Number.isSafeInteger(raw[field]) || raw[field] <= 0) {
        throw new Error("请将 " + field + " 设为大于 0 的整数，单位为字节。");
      }
    }
    if (Object.keys(raw).some((key) => !fields.has(key))) {
      throw new Error("规则含有模板以外的字段。请按模板核对字段名。");
    }

    return {
      version: raw.version,
      requiredFiles,
      allowedExtensions,
      maxFileBytes: raw.maxFileBytes,
      maxZipBytes: raw.maxZipBytes,
      topLevel: raw.topLevel
    };
  }

  function validateRequiredFiles(files, topLevel) {
    if (!Array.isArray(files)) {
      throw new Error("请将 requiredFiles 设为文件名数组。没有必需文件时可填 []。");
    }
    if (files.length > maxRequiredFiles) {
      throw new Error("requiredFiles 最多可填 " + maxRequiredFiles + " 个路径。请减少必需文件项。");
    }
    const names = new Set();
    for (const name of files) {
      if (typeof name !== "string" || /[\\\u0000-\u001f\u007f]/u.test(name) ||
          /^[a-z]:/i.test(name) ||
          name.split("/").some((part) => part === "" || part === "." || part === "..")) {
        throw new Error("请在 requiredFiles 中填写用 / 分隔的相对文件路径。");
      }
      if (topLevel === "root" && name.includes("/")) {
        throw new Error("topLevel 为 root 时，请在 requiredFiles 中填写不带目录的文件名。");
      }
      if (names.has(name)) {
        throw new Error("请删除 requiredFiles 中重复的文件名或路径。");
      }
      names.add(name);
    }
    return [...files];
  }

  function validateExtensions(extensions, requiredFiles) {
    if (!Array.isArray(extensions) || extensions.length === 0) {
      throw new Error("请在 allowedExtensions 数组中填写至少一个允许的扩展名，例如 .pdf。");
    }
    if (extensions.length > maxExtensions) {
      throw new Error("allowedExtensions 最多可填 " + maxExtensions + " 项。请减少扩展名。");
    }
    const seen = new Set();
    for (const extension of extensions) {
      if (typeof extension !== "string" || !/^\.[^./\\\s\u0000-\u001f\u007f]+$/u.test(extension)) {
        throw new Error("allowedExtensions 中的每项须以点开头并填写一个扩展名，例如 .pdf。");
      }
      if (Array.from(extension).length > maxExtensionLength) {
        throw new Error("allowedExtensions 的每项最多可填 " + maxExtensionLength + " 个字符，包括开头的点。");
      }
      const key = extension.toLowerCase();
      if (seen.has(key)) {
        throw new Error("请删除 allowedExtensions 中重复的扩展名。扩展名不区分大小写。");
      }
      seen.add(key);
    }
    for (const name of requiredFiles) {
      const extension = extensionFor(name);
      if (extension === "") {
        throw new Error("请在 requiredFiles 中为 “" + name + "” 指定带允许扩展名的文件名。");
      }
      if (!seen.has(extension)) {
        throw new Error(
          "requiredFiles 中的 “" + name + "” 使用了 " + extension +
          "。请将该扩展名加入 allowedExtensions，或修改必需文件名。"
        );
      }
    }
    return [...extensions];
  }


  function row(status, title, detail, fix = "") {
    return { status, title, detail, fix };
  }

  function evaluate(rules, { entries, archiveSize }) {
    const zipSize = archiveSize + " 字节，规则上限为 " + rules.maxZipBytes + " 字节。";
    if (archiveSize > rules.maxZipBytes) {
      const reason = "ZIP 超出规则上限，已跳过此项。";
      const fix = "减小 ZIP 到 " + rules.maxZipBytes + " 字节以内，再重新选择。";
      return [
        row("fail", "ZIP 大小", zipSize, fix),
        row("unchecked", "顶层目录", reason, fix),
        ...rules.requiredFiles.map((name) => row("unchecked", "必需文件", "“" + name + "”。" + reason, fix)),
        row("unchecked", "扩展名", reason, fix),
        row("unchecked", "单文件大小", reason, fix),
        contentRow()
      ];
    }

    const files = entries.filter((entry) => !entry.directory);
    const { result, prefix } = checkTopLevel(rules.topLevel, entries, files);
    return [
      row("pass", "ZIP 大小", zipSize),
      result,
      ...checkRequired(rules.requiredFiles, files, prefix),
      ...checkExtensions(rules.allowedExtensions, files),
      ...checkFileSizes(rules.maxFileBytes, files),
      contentRow()
    ];
  }

  function checkTopLevel(policy, entries, files) {
    const title = "顶层目录";
    if (policy === "any") {
      return { result: row("pass", title, "允许任意目录结构。必需文件路径从 ZIP 根目录起算。"), prefix: "" };
    }
    if (policy === "root") {
      const nested = entries.find(({ name, directory }) => directory || name.includes("/"));
      if (nested) {
        return {
          result: row("fail", title, "“" + nested.name + "” 使用了目录。", "将文件直接放入 ZIP 根目录，移除目录条目。"),
          prefix: ""
        };
      }
      return { result: row("pass", title, "文件直接放在 ZIP 根目录。"), prefix: "" };
    }

    const wrapperFix = "将所有文件和子目录放入同一个顶层目录，再重新打包。";
    const topFile = files.find(({ name }) => !name.includes("/"));
    if (topFile) {
      return {
        result: row("fail", title, "ZIP 根目录中有文件 “" + topFile.name + "”。", wrapperFix),
        prefix: null
      };
    }
    const roots = new Set(entries.map(({ name }) => name.split("/", 1)[0]));
    if (roots.size !== 1) {
      const examples = [...roots].slice(0, 5).join("、");
      const detail = roots.size === 0 ? "没有顶层目录。" : "找到 " + roots.size + " 个顶层目录（" + examples + "）。";
      return { result: row("fail", title, detail, wrapperFix), prefix: null };
    }
    const [wrapper] = roots;
    return {
      result: row("pass", title, "唯一顶层目录为 “" + wrapper + "/”。"),
      prefix: wrapper + "/"
    };
  }

  function checkRequired(requiredFiles, files, prefix) {
    const names = new Set(files.map(({ name }) => name));
    return requiredFiles.map((name) => {
      if (prefix === null) {
        return row("unchecked", "必需文件", "无法确定 “" + name + "” 所在的顶层目录。", "修正顶层目录后重新选择 ZIP。");
      }
      const path = prefix + name;
      if (names.has(path)) {
        return row("pass", "必需文件", "已找到 “" + path + "”。");
      }
      return row("fail", "必需文件", "缺少 “" + path + "”。", "加入 “" + path + "”，核对完整路径、文件名及大小写。");
    });
  }

  function extensionFor(name) {
    const base = name.slice(name.lastIndexOf("/") + 1);
    const dot = base.lastIndexOf(".");
    return dot > 0 && dot < base.length - 1 ? base.slice(dot).toLowerCase() : "";
  }

  function checkExtensions(allowedExtensions, files) {
    const allowed = new Set(allowedExtensions.map((extension) => extension.toLowerCase()));
    const invalid = files.filter(({ name }) => !allowed.has(extensionFor(name)));
    const display = allowedExtensions.slice(0, 6).join("、");
    const description = allowedExtensions.length <= 6
      ? display
      : display + " 等 " + allowedExtensions.length + " 项";
    if (invalid.length === 0) {
      return [row("pass", "扩展名", files.length + " 个文件符合允许的扩展名（" + description + "）。")];
    }
    return invalid.map(({ name }) => row(
      "fail", "扩展名", "“" + name + "” 的扩展名不在允许列表中。",
      "替换或移除该文件。允许的扩展名为 " + description + "。"
    ));
  }

  function checkFileSizes(limit, files) {
    const oversized = files.filter(({ size }) => size > limit);
    if (oversized.length === 0) {
      return [row("pass", "单文件大小", files.length + " 个文件的声明大小均在 " + limit + " 字节以内。")];
    }
    return oversized.map(({ name, size }) => row(
      "fail", "单文件大小", "“" + name + "” 声明为 " + size + " 字节，规则上限为 " + limit + " 字节。",
      "将该文件减小到 " + limit + " 字节以内，再重新打包。"
    ));
  }

  function contentRow() {
    return row(
      "unchecked", "文件内容与完整性", "检查仅使用 ZIP 目录和元数据。文件内容、实际解压后的大小和 CRC 均未检查。"
    );
  }

  const api = { template, validateRules, evaluate };
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  } else {
    root.SubmitRules = api;
  }
}(globalThis));
