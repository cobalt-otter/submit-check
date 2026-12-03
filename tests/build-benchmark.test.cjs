"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { evaluate, validateRules } = require("../rules.js");
const { readZip } = require("../zip.js");

const root = path.resolve(__dirname, "..");
const examples = path.join(root, "examples");

function benchmarkModule() {
  const file = path.join(root, "scripts", "benchmark.cjs");
  assert.ok(fs.existsSync(file), "Missing the reproducible metadata benchmark");
  return require(file);
}

test("the benchmark's 1,000-member archive is checked without reading its payloads", async () => {
  const { largeArchive, largeRuleInput, inspectSample } = benchmarkModule();
  const archive = largeArchive();
  const rules = validateRules(largeRuleInput(), "en");
  const result = await inspectSample(archive, rules, 1000);
  assert.equal(result.entries, 1000);
  assert.equal(result.archiveBytes, 32_870_022);
  assert.ok(result.bytesRead > 0 && result.bytesRead < 200_000);
  assert.ok(result.readCalls > 0 && result.readCalls < 4000);
  assert.ok(result.milliseconds >= 0);
});

test("the distribution demos show a safe metadata pass and missing declaration failure", async () => {
  const { readClassroomRules } = benchmarkModule();
  const rules = readClassroomRules();
  const valid = new Blob([fs.readFileSync(path.join(examples, "normal.zip"))]);
  const incomplete = new Blob([fs.readFileSync(path.join(examples, "missing-declaration.zip"))]);
  const validRows = evaluate(rules, await readZip(valid), "en");
  const incompleteRows = evaluate(rules, await readZip(incomplete), "en");
  assert.ok(validRows.every((row) => row.status !== "fail"));
  assert.ok(validRows.some((row) => row.code === "content-integrity" && row.status === "unchecked"));
  assert.ok(incompleteRows.some((row) => row.code === "required-pattern" && row.status === "fail"));
});
