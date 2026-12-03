"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { template, validateRules, evaluate } = require("../rules.js");

const defaults = {
  version: 1,
  requiredFiles: ["report.pdf", "declaration.pdf"],
  allowedExtensions: [".pdf", ".txt"],
  maxFileBytes: 10485760,
  maxZipBytes: 20971520,
  topLevel: "root"
};

test("the downloadable template is valid and matches the browser template", () => {
  const downloaded = JSON.parse(fs.readFileSync(path.join(__dirname, "../rules-template.json"), "utf8"));
  assert.deepEqual(downloaded, defaults);
  assert.deepEqual(template, downloaded);
  assert.deepEqual(validateRules(downloaded), defaults);
});

test("validation identifies invalid or missing fields", () => {
  assert.throws(() => validateRules(null), /JSON 对象/);
  assert.throws(() => validateRules({ ...defaults, version: "1" }), /version/);
  assert.throws(() => validateRules({ ...defaults, maxFileBytes: 0 }), /maxFileBytes/);
  assert.throws(() => validateRules({ ...defaults, maxZipBytes: 12.5 }), /maxZipBytes/);
  assert.throws(() => validateRules({ ...defaults, maxZipBytes: Number.MAX_SAFE_INTEGER + 1 }), /maxZipBytes/);
  assert.throws(() => validateRules({ ...defaults, maxZipBytes: undefined }), /maxZipBytes/);
  assert.throws(() => validateRules({ ...defaults, topLevel: "flat" }), /topLevel/);
  assert.throws(() => validateRules({ ...defaults, extra: true }), /字段/);
});

test("validation protects exact paths from ambiguous or unsafe spellings", () => {
  for (const name of ["", "/report.pdf", "a//report.pdf", "a/../report.pdf", "./report.pdf", "a\\report.pdf", "a/", "C:report.pdf", "a/\nreport.pdf"]) {
    assert.throws(() => validateRules({ ...defaults, topLevel: "any", requiredFiles: [name] }), /requiredFiles/);
  }
  assert.throws(() => validateRules({ ...defaults, requiredFiles: ["a/report.pdf"] }), /requiredFiles/);
  assert.throws(() => validateRules({ ...defaults, requiredFiles: ["a.pdf", "a.pdf"] }), /requiredFiles/);
  const names = ["A/report.pdf", "a/ Report.pdf"];
  assert.deepEqual(validateRules({ ...defaults, topLevel: "any", requiredFiles: names }).requiredFiles, names);
});

test("legacy rules reject Windows reserved filenames and folder components", () => {
  for (const name of ["CON.pdf", "forms/LpT1.txt/report.pdf", "aux .pdf", "COM¹.pdf"]) {
    assert.throws(
      () => validateRules({ ...defaults, topLevel: "any", requiredFiles: [name] }, "en"),
      { field: "requiredFiles", message: /Windows reserved name/ },
      name
    );
  }
  const names = ["CONference.pdf", "forms/LPT10/report.pdf", "COM0.pdf"];
  assert.deepEqual(validateRules({ ...defaults, topLevel: "any", requiredFiles: names }).requiredFiles, names);
});

test("validation rejects malformed extensions and case-insensitive duplicates", () => {
  for (const extensions of [[], "pdf", ["pdf"], ["."], [".pdf "], [".pdf", ".PDF"]]) {
    assert.throws(() => validateRules({ ...defaults, allowedExtensions: extensions }), /allowedExtensions/);
  }
  assert.deepEqual(validateRules({ ...defaults, allowedExtensions: [".PDF", ".c++"] }).allowedExtensions, [".PDF", ".c++"]);
});

function file(name, size = 16, compressedSize = size) {
  return { name, size, compressedSize, directory: false };
}

function directory(name) {
  return { name, size: 0, compressedSize: 0, directory: true };
}

function report(entries, overrides = {}, archiveSize = 300) {
  return evaluate(validateRules({ ...defaults, ...overrides }), { entries, archiveSize });
}

function rowsFor(rows, title) {
  return rows.filter((row) => row.title === title);
}

test("a valid ZIP passes metadata checks and marks content, actual size and CRC unchecked", () => {
  const rows = report([file("report.pdf"), file("declaration.pdf"), file("notes.TXT")]);
  assert.equal(rows.some(({ status }) => status === "fail"), false);
  assert.deepEqual(rowsFor(rows, "必需文件").map(({ status }) => status), ["pass", "pass"]);
  assert.equal(rowsFor(rows, "扩展名")[0].status, "pass");
  assert.equal(rowsFor(rows, "单文件大小")[0].status, "pass");
  const unchecked = rows.filter(({ status }) => status === "unchecked");
  assert.equal(unchecked.length, 1);
  assert.match(unchecked[0].detail, /内容/);
  assert.match(unchecked[0].detail, /实际解压.*大小/);
  assert.match(unchecked[0].detail, /CRC/);
});

test("a declaration with different casing does not satisfy its required filename", () => {
  const rows = report([file("report.pdf"), file("Declaration.PDF")]);
  const required = rowsFor(rows, "必需文件");
  assert.deepEqual(required.map(({ status }) => status), ["pass", "fail"]);
  assert.match(required[1].detail, /declaration\.pdf/);
  assert.match(required[1].fix, /declaration\.pdf/);
  assert.equal(rowsFor(rows, "扩展名")[0].status, "pass");
});

test("single-folder mode matches paths relative to an implicit or explicit wrapper", () => {
  const files = [file("Team/report.pdf"), file("Team/forms/declaration.pdf")];
  for (const entries of [files, [directory("Team/"), directory("Team/forms/"), ...files]]) {
    const rows = report(entries, { topLevel: "single-folder", requiredFiles: ["report.pdf", "forms/declaration.pdf"] });
    assert.equal(rowsFor(rows, "顶层目录")[0].status, "pass");
    assert.deepEqual(rowsFor(rows, "必需文件").map(({ status }) => status), ["pass", "pass"]);
    assert.equal(rowsFor(rows, "扩展名")[0].status, "pass");
  }
});

test("single-folder mode requires a unique wrapper before checking required paths", () => {
  const files = [file("Team1/report.pdf"), file("Team2/declaration.pdf")];
  const rows = report(files, { topLevel: "single-folder" });
  assert.equal(rowsFor(rows, "顶层目录")[0].status, "fail");
  assert.match(rowsFor(rows, "顶层目录")[0].detail, /Team1.*Team2/);
  assert.deepEqual(rowsFor(rows, "必需文件").map(({ status }) => status), ["unchecked", "unchecked"]);
  assert.equal(rowsFor(rows, "扩展名")[0].status, "pass");
});

test("single-folder mode rejects a top-level file even if a wrapper exists", () => {
  const rows = report([file("Team/report.pdf"), file("declaration.pdf")], { topLevel: "single-folder" });
  assert.equal(rowsFor(rows, "顶层目录")[0].status, "fail");
  assert.match(rowsFor(rows, "顶层目录")[0].detail, /declaration\.pdf/);
});

test("root mode forbids explicit or implicit directories", () => {
  for (const entries of [[directory("notes/")], [file("notes/report.pdf")]]) {
    const rows = report(entries);
    assert.equal(rowsFor(rows, "顶层目录")[0].status, "fail");
    assert.match(rowsFor(rows, "顶层目录")[0].detail, /notes\//);
  }
});

test("any mode looks for exact archive-relative file paths and excludes directory entries", () => {
  const rows = report(
    [file("report.pdf"), file("forms/report.pdf"), directory("forms/declaration.pdf/")],
    { topLevel: "any", requiredFiles: ["forms/report.pdf", "forms/declaration.pdf"] }
  );
  assert.equal(rowsFor(rows, "顶层目录")[0].status, "pass");
  assert.deepEqual(rowsFor(rows, "必需文件").map(({ status }) => status), ["pass", "fail"]);
});

test("extensions use the last suffix of each filename and list invalid members", () => {
  const rows = report(
    [file("example.pdf.exe"), file("images.pdf/cover"), file(".pdf"), file("README.PDF")],
    { topLevel: "any", requiredFiles: [] }
  );
  const extensionRows = rowsFor(rows, "扩展名");
  assert.deepEqual(extensionRows.map(({ status }) => status), ["fail", "fail", "fail"]);
  for (const [index, name] of ["example.pdf.exe", "images.pdf/cover", ".pdf"].entries()) {
    assert.ok(extensionRows[index].detail.includes(name));
    assert.ok(extensionRows[index].fix.includes(".pdf"));
  }
});

test("size rules include the boundary and use each member's declared uncompressed size", () => {
  const files = [file("report.pdf", 100, 5), file("declaration.pdf", 101, 2)];
  const rows = report(files, { maxFileBytes: 100, maxZipBytes: 300 }, 300);
  assert.equal(rowsFor(rows, "ZIP 大小")[0].status, "pass");
  const sizeRows = rowsFor(rows, "单文件大小");
  assert.equal(sizeRows.length, 1);
  assert.equal(sizeRows[0].status, "fail");
  assert.match(sizeRows[0].detail, /declaration\.pdf.*101.*100/);
  assert.match(sizeRows[0].fix, /100/);
});

test("an oversized ZIP never reports passes or inspects its entries", () => {
  const rows = report([file("report.pdf"), file("declaration.pdf")], { maxZipBytes: 299 }, 300);
  assert.equal(rows[0].title, "ZIP 大小");
  assert.equal(rows[0].status, "fail");
  assert.match(rows[0].detail, /300.*299/);
  assert.ok(rows.length > 1);
  assert.ok(rows.slice(1).every(({ status }) => status === "unchecked"));
});

test("a rule may name at most 256 required paths and 64 extensions", () => {
  const requiredFiles = Array.from({ length: 256 }, (_, index) => "file-" + index + ".pdf");
  const allowedExtensions = [".pdf", ...Array.from({ length: 63 }, (_, index) => ".part" + index)];
  assert.equal(validateRules({ ...defaults, requiredFiles, allowedExtensions }).requiredFiles.length, 256);
  assert.equal(validateRules({ ...defaults, requiredFiles, allowedExtensions }).allowedExtensions.length, 64);
  assert.throws(
    () => validateRules({ ...defaults, requiredFiles: [...requiredFiles, "extra.pdf"] }),
    /requiredFiles.*256/
  );
  assert.throws(
    () => validateRules({ ...defaults, allowedExtensions: [...allowedExtensions, ".extra"] }),
    /allowedExtensions.*64/
  );
});

test("an extension may occupy at most 32 characters including its leading dot", () => {
  const maximum = "." + "x".repeat(31);
  const accepted = validateRules({ ...defaults, allowedExtensions: [".pdf", maximum] });
  assert.equal(accepted.allowedExtensions[1], maximum);
  assert.throws(
    () => validateRules({ ...defaults, allowedExtensions: [".pdf", maximum + "x"] }),
    /allowedExtensions.*32/
  );
});

test("required paths must have an allowed final filename suffix", () => {
  assert.throws(
    () => validateRules({ ...defaults, topLevel: "any", requiredFiles: ["forms/declaration.pdf.exe"] }),
    /requiredFiles.*declaration\.pdf\.exe.*allowedExtensions/
  );
  assert.throws(
    () => validateRules({ ...defaults, requiredFiles: ["README"] }),
    /requiredFiles.*README.*扩展名/
  );
  assert.equal(validateRules({ ...defaults, requiredFiles: ["REPORT.PDF"] }).requiredFiles[0], "REPORT.PDF");
});

test("repair advice keeps a large extension list compact per invalid member", () => {
  const allowedExtensions = [".pdf", ...Array.from({ length: 63 }, (_, index) => ".part" + index)];
  const rows = report([file("bad.exe")], { requiredFiles: [], allowedExtensions });
  const [result] = rowsFor(rows, "扩展名");
  assert.equal(result.status, "fail");
  assert.match(result.fix, /\.pdf/);
  assert.match(result.fix, /64/);
  assert.doesNotMatch(result.fix, /\.part62/);
});
