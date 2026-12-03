"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { presets, validateRules, evaluate } = require("../rules.js");

const base = Object.freeze({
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
});

test("version 2 returns an independent, reimportable rule object", () => {
  const rules = validateRules(base, "en");
  assert.deepEqual(rules, base);
  assert.notEqual(rules.requiredPatterns, base.requiredPatterns);
  assert.deepEqual(validateRules(JSON.parse(JSON.stringify(rules))), base);
});

test("version 2 rejects unknown, missing and out-of-range rule fields", () => {
  assert.throws(() => validateRules({ ...base, requiredFiles: [] }, "en"), /requiredFiles/);
  assert.throws(() => validateRules({ ...base, optionalPatterns: undefined }, "en"), /optionalPatterns/);
  for (const [field, invalid] of [
    ["maxFileBytes", 0],
    ["maxZipBytes", "12"],
    ["maxTotalBytes", Number.MAX_SAFE_INTEGER + 1],
    ["maxFiles", 1001],
    ["maxDepth", 65],
    ["maxDepth", 2.5],
    ["topLevel", "flat"]
  ]) {
    assert.throws(() => validateRules({ ...base, [field]: invalid }, "en"), new RegExp(field));
  }
  assert.throws(() => validateRules(null, "en"), /JSON object/);
});

test("v2 glob syntax is bounded and restricted to safe relative paths", () => {
  const candidates = [
    "", "/report.pdf", "a//report.pdf", "a/../report.pdf", "a/", "C:report.pdf",
    "a\\report.pdf", "a/\u202ereport.pdf", "a /report.pdf", "a/***/report.pdf",
    "r**.pdf", "r".repeat(253) + ".pdf"
  ];
  for (const pattern of candidates) {
    assert.throws(
      () => validateRules({ ...base, topLevel: "any", requiredPatterns: [pattern] }, "en"),
      /requiredPatterns/,
      pattern
    );
  }
  assert.throws(() => validateRules({ ...base, optionalPatterns: ["a/*.txt"] }, "en"), /optionalPatterns/);
  const choices = Array.from({ length: 65 }, (_, index) => "example" + index + ".pdf");
  assert.throws(() => validateRules({ ...base, requiredPatterns: choices }, "en"), /requiredPatterns.*64/);
  const glob = "report?/**/*.PDF";
  assert.deepEqual(validateRules({ ...base, topLevel: "any", requiredPatterns: [glob] }).requiredPatterns, [glob]);
});

test("v2 pattern fields reject paths with a fixed Windows reserved name", () => {
  for (const field of ["requiredPatterns", "optionalPatterns", "forbiddenPatterns"]) {
    for (const [pattern, component] of [
      ["cOn.pdf", "cOn.pdf"],
      ["forms/LPT1.txt/report.pdf", "LPT1.txt"],
      ["COM¹.*", "COM¹.*"]
    ]) {
      assert.throws(
        () => validateRules({ ...base, topLevel: "any", [field]: [pattern] }, "en"),
        error => error.field === field && error.message.includes(field) &&
          error.message.includes(component) && /Windows reserved name/.test(error.message),
        pattern
      );
    }
  }
  const requiredPatterns = ["CONference.pdf", "LPT10.pdf", "COM0.pdf", "forms/CON?.pdf", "**/NUL-*.txt"];
  const rules = validateRules({ ...base, topLevel: "any", requiredPatterns });
  assert.deepEqual(rules.requiredPatterns, requiredPatterns);
});

test("contradictory exact required paths and duplicate mixed-case suffixes are rejected", () => {
  assert.throws(() => validateRules({ ...base, allowedExtensions: [".pdf", ".PDF"] }, "en"), /allowedExtensions/);
  assert.throws(() => validateRules({ ...base, requiredPatterns: ["report.exe"] }, "en"), /requiredPatterns.*report\.exe.*allowedExtensions/);
  assert.throws(() => validateRules({ ...base, forbiddenPatterns: ["report.pdf"] }, "en"), /requiredPatterns.*forbiddenPatterns/);
  assert.throws(() => validateRules({ ...base, optionalPatterns: ["notes.txt", "notes.txt"] }, "en"), /optionalPatterns/);
});

test("each downloadable v2 preset implements the matching browser policy", () => {
  assert.deepEqual(Object.keys(presets), ["coursework", "competition", "portfolio"]);
  assert.deepEqual(validateRules(presets.coursework), base);
  for (const name of Object.keys(presets)) {
    const preset = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "presets", name + ".json"), "utf8"));
    assert.deepEqual(validateRules(preset), presets[name]);
  }
});

function file(name, size = 20) {
  return { name, size, compressedSize: 10, directory: false };
}

function directory(name) {
  return { name, size: 0, compressedSize: 0, directory: true };
}

function report(entries, overrides = {}, metadata = {}, lang = "en") {
  const rules = validateRules({ ...base, ...overrides });
  return evaluate(rules, { entries, archiveSize: 300, ...metadata }, lang);
}

function statuses(rows, code) {
  return rows.filter((row) => row.code === code).map(({ status }) => status);
}

test("required, optional and forbidden patterns match file paths with case-sensitive globs", () => {
  const rows = report([
    file("Team/report.pdf"),
    file("Team/forms/final/declaration.PDF"),
    file("Team/projects/📄.pdf"),
    file("Team/projects/nested/deep.pdf"),
    file("Team/draft-01.pdf"),
    file("Team/readme.txt"),
    directory("Team/notes.txt/")
  ], {
    topLevel: "single-folder",
    maxDepth: 8,
    requiredPatterns: ["report.pdf", "**/declaration.PDF", "**/readme.txt"],
    optionalPatterns: ["projects/?.pdf", "notes.txt"],
    forbiddenPatterns: ["**/draft-*.pdf"]
  });
  assert.deepEqual(statuses(rows, "required-pattern"), ["pass", "pass", "pass"]);
  assert.deepEqual(statuses(rows, "optional-pattern"), ["pass", "pass"]);
  const unicodeMatch = rows.find(({ code, detail }) => code === "optional-pattern" && detail.includes("📄"));
  assert.ok(unicodeMatch);
  assert.doesNotMatch(unicodeMatch.detail, /deep\.pdf/);
  assert.deepEqual(statuses(rows, "forbidden-pattern"), ["fail"]);
  assert.match(rows.find((row) => row.code === "forbidden-pattern").fix, /draft-\*\.pdf/);
  assert.equal(rows.filter(({ status }) => status === "fail").length, 1);
  for (const row of rows) {
    assert.deepEqual(Object.keys(row).sort(), ["code", "detail", "fix", "status", "title"]);
  }
});

test("a regular wildcard spans only one component and never accepts different casing", () => {
  const entries = [file("notes/final/draft.txt"), file("REPORT.pdf"), directory("cover.pdf/")];
  const rows = report(entries, {
    topLevel: "any",
    maxDepth: 8,
    requiredPatterns: ["notes/*.txt", "report.pdf", "cover.pdf"],
    optionalPatterns: ["missing.txt"],
    forbiddenPatterns: ["*.txt"]
  });
  assert.deepEqual(statuses(rows, "required-pattern"), ["fail", "fail", "fail"]);
  assert.deepEqual(statuses(rows, "optional-pattern"), ["pass"]);
  assert.deepEqual(statuses(rows, "forbidden-pattern"), ["pass"]);
  assert.deepEqual(statuses(rows, "extension"), ["pass"]);
});

test("a globstar works in the middle of a path with zero or multiple components", () => {
  const rules = { topLevel: "any", maxDepth: 8, requiredPatterns: ["notes/**/final/*.txt"] };
  for (const name of ["notes/final/summary.txt", "notes/a/b/final/summary.txt"]) {
    assert.deepEqual(statuses(report([file(name)], rules), "required-pattern"), ["pass"]);
  }
  assert.deepEqual(statuses(report([file("notes/a/file.txt")], rules), "required-pattern"), ["fail"]);
});

test("editing numeric file, aggregate, count and depth bounds changes checkable results", () => {
  const entries = [file("Team/report.pdf", 40), file("Team/forms/declaration.pdf", 60), directory("Team/")];
  const rules = {
    topLevel: "single-folder",
    requiredPatterns: ["report.pdf", "forms/declaration.pdf"],
    maxZipBytes: 300,
    maxTotalBytes: 100,
    maxFileBytes: 60,
    maxFiles: 2,
    maxDepth: 2
  };
  const boundary = report(entries, rules);
  for (const code of ["zip-size", "total-size", "file-size", "file-count", "path-depth"]) {
    assert.deepEqual(statuses(boundary, code), ["pass"]);
  }
  const strict = report(entries, { ...rules, maxTotalBytes: 99, maxFileBytes: 59, maxFiles: 1, maxDepth: 1 });
  for (const code of ["total-size", "file-size", "file-count", "path-depth"]) {
    assert.deepEqual(statuses(strict, code), ["fail"]);
    assert.ok(strict.find((row) => row.code === code).fix);
  }
  assert.match(strict.find((row) => row.code === "path-depth").detail, /forms\/declaration\.pdf/);
  assert.match(strict.find((row) => row.code === "total-size").detail, /100.*99/);
  assert.match(strict.find((row) => row.code === "file-size").detail, /declaration\.pdf.*60.*59/);
});

test("large totals retain the exact sum of declared sizes", () => {
  const entries = [file("report.pdf", Number.MAX_SAFE_INTEGER), file("declaration.pdf", 12)];
  const rows = report(entries, { maxTotalBytes: Number.MAX_SAFE_INTEGER, maxFileBytes: Number.MAX_SAFE_INTEGER });
  assert.deepEqual(statuses(rows, "total-size"), ["fail"]);
  assert.match(rows.find((row) => row.code === "total-size").detail, /9007199254741003/);
});

test("directory input keeps ZIP size and content coverage visibly unchecked", () => {
  const entries = [file("report.pdf"), file("declaration.pdf")];
  const rows = report(entries, {}, { source: "directory", archiveSize: null });
  assert.ok(rows.every((row) => row.status !== "fail"));
  assert.deepEqual(statuses(rows, "zip-size"), ["unchecked"]);
  assert.deepEqual(statuses(rows, "total-size"), ["pass"]);
  assert.match(rows.find((row) => row.code === "file-size").detail, /browser/i);
  assert.match(rows.find((row) => row.code === "content-integrity").detail, /empty directories/i);
  assert.deepEqual(statuses(rows, "content-integrity"), ["unchecked"]);
});

test("missing byte claims or member-list information do not create clean passes", () => {
  const unknownSize = report([file("report.pdf"), file("declaration.pdf", null)]);
  assert.deepEqual(statuses(unknownSize, "file-size"), ["unchecked"]);
  assert.deepEqual(statuses(unknownSize, "total-size"), ["unchecked"]);
  const definiteExcess = report([file("report.pdf", 30), file("declaration.pdf", null)], { maxTotalBytes: 29 });
  assert.deepEqual(statuses(definiteExcess, "total-size"), ["fail"]);
  const unknownArchive = report([file("report.pdf"), file("declaration.pdf")], {}, { archiveSize: null });
  assert.deepEqual(statuses(unknownArchive, "zip-size"), ["unchecked"]);
  assert.deepEqual(statuses(report(null), "metadata"), ["unchecked"]);
});

test("unsafe, duplicate, case-folded and file-directory collisions are explicit failures", () => {
  const cases = [
    ["path-safety", [file("../report.pdf")]],
    ["path-safety", [file("CON.pdf")]],
    ["duplicate-path", [file("report.pdf"), file("report.pdf")]],
    ["case-collision", [file("Report.pdf"), file("report.pdf")]],
    ["case-collision", [file("café/one.pdf"), file("cafe\u0301/two.pdf")]],
    ["case-collision", [file("Forms/one.pdf"), file("forms/two.pdf")]],
    ["path-collision", [file("forms"), file("forms/nested.pdf")]],
    ["path-collision", [file("forms"), directory("forms/")]]
  ];
  for (const [code, entries] of cases) {
    const rows = report(entries, { topLevel: "any" }, { source: "directory", archiveSize: null });
    assert.deepEqual(statuses(rows, code), ["fail"], code);
    assert.ok(rows.find((row) => row.code === code).fix);
    assert.ok(rows.every((row) => row.status !== "pass"));
  }
  const valid = report([directory("forms/"), file("forms/report.pdf"), file("forms/declaration.pdf")],
    { topLevel: "any", maxDepth: 2, requiredPatterns: ["forms/report.pdf", "forms/declaration.pdf"] });
  assert.deepEqual(statuses(valid, "required-pattern"), ["pass", "pass"]);
});

test("v2 failures stay sorted with stable codes when archive order or locale changes", () => {
  const entries = [file("z.exe"), file("draft-a.pdf"), file("a.exe"), file("draft-z.pdf")];
  const rules = { maxFiles: 2 };
  const english = report(entries, rules);
  const reordered = report([...entries].reverse(), rules);
  const chinese = report(entries, rules, {}, "zh-CN");
  assert.deepEqual(reordered, english);
  assert.deepEqual(chinese.map(({ code, status }) => [code, status]), english.map(({ code, status }) => [code, status]));
  assert.notEqual(chinese[0].title, english[0].title);
  const failures = english.filter(({ status }) => status === "fail");
  assert.deepEqual(failures.map(({ code }) => code), [...failures.map(({ code }) => code)].sort());
  const extensions = english.filter(({ code }) => code === "extension");
  assert.match(extensions[0].detail, /a\.exe/);
  assert.match(extensions[1].detail, /z\.exe/);
});

test("v2 skips all entry checks on a known ZIP-size failure without reading entries", () => {
  const rules = validateRules({ ...base, maxZipBytes: 299 });
  const rows = evaluate(rules, { archiveSize: 300, get entries() { throw new Error("unexpected read"); } }, "en");
  assert.deepEqual(statuses(rows, "zip-size"), ["fail"]);
  assert.ok(rows.every(({ status }) => status !== "pass"));
  for (const code of ["required-pattern", "forbidden-pattern", "total-size", "file-count", "path-depth"]) {
    assert.ok(statuses(rows, code).every((status) => status === "unchecked"));
  }
});

test("entry count and glob work limits fail closed with repair instructions", () => {
  const files = Array.from({ length: 1001 }, (_, index) => file("a".repeat(400) + index + ".pdf"));
  const rules = { requiredPatterns: ["*" + "a".repeat(100) + "b?.pdf"] };
  for (const entries of [files, files.slice(0, 1000)]) {
    const rows = report(entries, rules);
    assert.deepEqual(statuses(rows, "resource-limit"), ["fail"]);
    assert.ok(rows.find((row) => row.code === "resource-limit").fix);
    assert.ok(rows.filter((row) => row.code !== "zip-size").every(({ status }) => status !== "pass"));
  }
});
