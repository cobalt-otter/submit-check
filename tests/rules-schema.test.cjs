"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { template, presets, validateRules } = require("../rules.js");

function loadSchema(version) {
  return JSON.parse(fs.readFileSync(path.join(__dirname, "..", "schemas", "rules-v" + version + ".schema.json"), "utf8"));
}

// Evaluate the standard structural keywords used by these schemas without a test dependency.
// Cross-field semantic checks are exercised separately against the browser validator below.
function accepts(schema, value) {
  if (Object.hasOwn(schema, "const") && value !== schema.const) return false;
  if (schema.enum && !schema.enum.includes(value)) return false;
  if (schema.type === "object" && (!value || typeof value !== "object" || Array.isArray(value))) return false;
  if (schema.type === "array" && !Array.isArray(value)) return false;
  if (schema.type === "string" && typeof value !== "string") return false;
  if (schema.type === "integer" && !Number.isInteger(value)) return false;
  if (typeof value === "string") {
    const length = Array.from(value).length;
    if (length < schema.minLength || length > schema.maxLength) return false;
    if (schema.pattern && !new RegExp(schema.pattern, "u").test(value)) return false;
  }
  if (typeof value === "number" && (value < schema.minimum || value > schema.maximum)) return false;
  if (Array.isArray(value)) {
    if (value.length < schema.minItems || value.length > schema.maxItems) return false;
    if (schema.uniqueItems && new Set(value).size !== value.length) return false;
    if (schema.items && !value.every((item) => accepts(schema.items, item))) return false;
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    if (schema.required?.some((key) => !Object.hasOwn(value, key))) return false;
    for (const [key, item] of Object.entries(value)) {
      const property = schema.properties && Object.hasOwn(schema.properties, key) ? schema.properties[key] : undefined;
      if ((schema.additionalProperties === false && !property) || (property && !accepts(property, item))) return false;
    }
  }
  if (schema.allOf?.some((item) => !accepts(item, value))) return false;
  return !schema.if || !accepts(schema.if, value) || accepts(schema.then, value);
}

function runtimeAccepts(input, version) {
  try {
    return validateRules(input).version === version;
  } catch {
    return false;
  }
}

test("v1 schema and runtime agree on the template, bounds and relative path grammar", () => {
  const schema = loadSchema(1);
  const { maxZipBytes, ...missingLimit } = template;
  const nonRoot = { ...template, topLevel: "any" };
  const maxNames = Array.from({ length: 256 }, (_, index) => "t" + index + ".pdf");
  const longExtension = "." + "𐐀".repeat(31);
  const maxDepth = "d/".repeat(63) + "r.pdf";
  const maxLength = "r".repeat(1020) + ".pdf";
  const cases = [
    [template, true],
    [missingLimit, false],
    [{ ...template, additional: true }, false],
    [{ ...template, version: "1" }, false],
    [{ ...template, maxZipBytes: maxZipBytes + 0.5 }, false],
    [{ ...template, maxZipBytes: Number.MAX_SAFE_INTEGER }, true],
    [{ ...template, maxZipBytes: Number.MAX_SAFE_INTEGER + 1 }, false],
    [{ ...template, requiredFiles: Array(2).fill("report.pdf") }, false],
    [{ ...template, requiredFiles: maxNames }, true],
    [{ ...template, requiredFiles: [...maxNames, "overflow.pdf"] }, false],
    [{ ...template, requiredFiles: ["forms/report.pdf"] }, false],
    [{ ...nonRoot, requiredFiles: ["forms/report.pdf"] }, true],
    [{ ...nonRoot, requiredFiles: ["forms/../report.pdf"] }, false],
    [{ ...nonRoot, requiredFiles: ["forms/\u2028/report.pdf"] }, false],
    [{ ...nonRoot, requiredFiles: ["forms/*/report.pdf"] }, false],
    [{ ...nonRoot, requiredFiles: ["forms /report.pdf"] }, false],
    [{ ...nonRoot, requiredFiles: [maxDepth] }, true],
    [{ ...nonRoot, requiredFiles: ["d/" + maxDepth] }, false],
    [{ ...nonRoot, requiredFiles: [maxLength] }, true],
    [{ ...nonRoot, requiredFiles: ["r" + maxLength] }, false],
    [{ ...nonRoot, requiredFiles: ["forms/\u2028/a\\bad.pdf"] }, false],
    [{ ...nonRoot, requiredFiles: ["F:report.pdf"] }, false],
    [{ ...template, allowedExtensions: [".pdf", longExtension] }, true],
    [{ ...template, allowedExtensions: [".pdf", longExtension + "𐐀"] }, false]
  ];
  for (const [input, expected] of cases) {
    assert.equal(accepts(schema, input), expected, JSON.stringify(input));
    assert.equal(runtimeAccepts(input, 1), expected, JSON.stringify(input));
  }
});

test("v2 schema and runtime agree on presets, pattern syntax and numeric bounds", () => {
  const schema = loadSchema(2);
  const { forbiddenPatterns, ...missingPatterns } = presets.coursework;
  const nonRoot = { ...presets.coursework, topLevel: "any" };
  const maxPatterns = Array.from({ length: 64 }, (_, index) => "file" + index + ".pdf");
  const maxDepth = Array(63).fill("d").join("/") + "/r.pdf";
  const maxLength = "甲".repeat(252) + ".pdf";
  const cases = [
    ...Object.values(presets).map((preset) => [preset, true]),
    [template, false],
    [missingPatterns, false],
    [{ ...nonRoot, unknownField: 1 }, false],
    [{ ...nonRoot, maxDepth: 64, maxFiles: 1000 }, true],
    [{ ...nonRoot, maxDepth: 65, maxFiles: 1000 }, false],
    [{ ...nonRoot, maxDepth: 64, maxFiles: 1001 }, false],
    [{ ...nonRoot, maxTotalBytes: Number.MAX_SAFE_INTEGER + 1 }, false],
    [{ ...nonRoot, maxTotalBytes: 0 }, false],
    [{ ...nonRoot, maxTotalBytes: 1 }, true],
    [{ ...nonRoot, allowedExtensions: [] }, false],
    [{ ...nonRoot, optionalPatterns: maxPatterns }, true],
    [{ ...nonRoot, optionalPatterns: [...maxPatterns, "overflow.pdf"] }, false],
    [{ ...nonRoot, forbiddenPatterns: [...forbiddenPatterns, forbiddenPatterns[0]] }, false],
    [{ ...nonRoot, requiredPatterns: [maxDepth] }, true],
    [{ ...nonRoot, requiredPatterns: ["d/" + maxDepth] }, false],
    [{ ...nonRoot, requiredPatterns: [maxLength] }, true],
    [{ ...nonRoot, requiredPatterns: ["甲" + maxLength] }, false],
    [{ ...nonRoot, requiredPatterns: ["a/**/b/r?.pdf"] }, true],
    [{ ...nonRoot, requiredPatterns: ["a/***/b/r?.pdf"] }, false],
    [{ ...nonRoot, requiredPatterns: ["a/**b/r?.pdf"] }, false],
    [{ ...nonRoot, requiredPatterns: ["../r.pdf"] }, false],
    [{ ...nonRoot, requiredPatterns: ["hidden /r.pdf"] }, false],
    [{ ...nonRoot, requiredPatterns: ["hidden./r.pdf"] }, false],
    [{ ...nonRoot, requiredPatterns: ["/r.pdf"] }, false],
    [{ ...nonRoot, requiredPatterns: ["a\u202e/r.pdf"] }, false],
    [{ ...nonRoot, requiredPatterns: ["a\u2028/r.pdf"] }, false],
    [{ ...nonRoot, requiredPatterns: ["**"] }, true],
    [{ ...nonRoot, requiredPatterns: ["**//r.pdf"] }, false],
    [{ ...presets.coursework, optionalPatterns: ["a/*.txt"] }, false],
    [{ ...presets.coursework, forbiddenPatterns: ["a/*.txt"] }, false]
  ];
  for (const [input, expected] of cases) {
    assert.equal(accepts(schema, input), expected, JSON.stringify(input));
    assert.equal(runtimeAccepts(input, 2), expected, JSON.stringify(input));
  }
});

test("runtime enforces the documented cross-field and case-folding constraints", () => {
  const cases = [
    [1, { ...template, requiredFiles: ["conflict.docx"] }, /requiredFiles.*allowedExtensions/],
    [1, { ...template, allowedExtensions: [".pdf", ".PDF"] }, /allowedExtensions/],
    [1, { ...template, requiredFiles: ["CON.pdf"] }, /Windows reserved name/],
    [1, { ...template, requiredFiles: ["甲".repeat(341) + ".pdf"] }, /1024 bytes/],
    [2, { ...presets.coursework, requiredPatterns: ["CON.*"] }, /Windows reserved name/],
    [2, { ...presets.coursework, allowedExtensions: [".pdf", ".PDF"] }, /allowedExtensions/],
    [2, { ...presets.coursework, requiredPatterns: ["conflict.docx"] }, /requiredPatterns.*allowedExtensions/],
    [2, { ...presets.coursework, forbiddenPatterns: ["report.pdf"] }, /requiredPatterns.*forbiddenPatterns/]
  ];
  for (const [version, input, expected] of cases) {
    assert.equal(accepts(loadSchema(version), input), true);
    assert.throws(() => validateRules(input, "en"), expected);
  }
});

for (const rule of [template, presets.coursework]) {
  test("v" + rule.version + " rejects suffixes that cannot appear in a portable filename", () => {
    const schema = loadSchema(rule.version);
    for (const suffix of [".*", ".p?f", ".a:b", ".a|b", ".a<b", ".a>b", '.a"b', ".p\u202edf", ".a\u0085b"]) {
      const input = { ...rule, allowedExtensions: [...rule.allowedExtensions, suffix] };
      assert.throws(() => validateRules(input, "en"), { field: "allowedExtensions", message: /allowedExtensions/ });
      assert.throws(() => validateRules(input), /扩展名/);
      assert.equal(accepts(schema, input), false, suffix);
    }
    const valid = { ...rule, allowedExtensions: [...rule.allowedExtensions, ".c++", ".文本", ".con"] };
    assert.equal(accepts(schema, valid), true);
    assert.deepEqual(validateRules(valid), valid);
  });
}
