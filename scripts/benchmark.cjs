"use strict";

const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { performance } = require("node:perf_hooks");
const { evaluate, validateRules } = require("../rules.js");
const { readZip } = require("../zip.js");

const ROOT = path.resolve(__dirname, "..");
const RUNS = 11;
const LARGE_ENTRIES = 1000;
const MEMBER_BYTES = 32 * 1024;
const MEMBER_CRC32 = 0x011ffca6; // CRC32 of 32 KiB of zero bytes.
const DOS_DATE = (40 << 9) | (1 << 5) | 1; // 2020-01-01
const LOCAL_HEADER = 30;
const CENTRAL_HEADER = 46;
const END_RECORD = 22;

function example(name) {
  return fs.readFileSync(path.join(ROOT, "examples", name));
}

function readClassroomRules() {
  return validateRules(JSON.parse(example("classroom-v2.json").toString("utf8")), "en");
}

function largeRuleInput() {
  return {
    ...readClassroomRules(),
    requiredPatterns: ["file-0000.txt"],
    optionalPatterns: ["file-*.txt"],
    maxZipBytes: 64 * 1024 * 1024,
    maxTotalBytes: 64 * 1024 * 1024,
    maxFiles: LARGE_ENTRIES,
  };
}

// An ordinary classic ZIP with 1,000 stored files of 32 KiB zero bytes.
// Its contents and checksums are synthetic and fixed before measurement.
function largeArchive() {
  const nameBytes = Buffer.byteLength("file-0000.txt");
  const localStride = LOCAL_HEADER + nameBytes + MEMBER_BYTES;
  const centralStride = CENTRAL_HEADER + nameBytes;
  const centralOffset = LARGE_ENTRIES * localStride;
  const centralSize = LARGE_ENTRIES * centralStride;
  const end = centralOffset + centralSize;
  const bytes = Buffer.alloc(end + END_RECORD);

  for (let entry = 0; entry < LARGE_ENTRIES; entry += 1) {
    const name = "file-" + String(entry).padStart(4, "0") + ".txt";
    const local = entry * localStride;
    const central = centralOffset + entry * centralStride;
    bytes.writeUInt32LE(0x04034b50, local);
    bytes.writeUInt16LE(20, local + 4);
    bytes.writeUInt16LE(DOS_DATE, local + 12);
    bytes.writeUInt32LE(MEMBER_CRC32, local + 14);
    bytes.writeUInt32LE(MEMBER_BYTES, local + 18);
    bytes.writeUInt32LE(MEMBER_BYTES, local + 22);
    bytes.writeUInt16LE(nameBytes, local + 26);
    bytes.write(name, local + LOCAL_HEADER, nameBytes, "ascii");

    bytes.writeUInt32LE(0x02014b50, central);
    bytes.writeUInt16LE((3 << 8) | 20, central + 4); // Unix, ZIP 2.0
    bytes.writeUInt16LE(20, central + 6);
    bytes.writeUInt16LE(DOS_DATE, central + 14);
    bytes.writeUInt32LE(MEMBER_CRC32, central + 16);
    bytes.writeUInt32LE(MEMBER_BYTES, central + 20);
    bytes.writeUInt32LE(MEMBER_BYTES, central + 24);
    bytes.writeUInt16LE(nameBytes, central + 28);
    bytes.writeUInt32LE(0o100644 * 65536, central + 38);
    bytes.writeUInt32LE(local, central + 42);
    bytes.write(name, central + CENTRAL_HEADER, nameBytes, "ascii");
  }

  bytes.writeUInt32LE(0x06054b50, end);
  bytes.writeUInt16LE(LARGE_ENTRIES, end + 8);
  bytes.writeUInt16LE(LARGE_ENTRIES, end + 10);
  bytes.writeUInt32LE(centralSize, end + 12);
  bytes.writeUInt32LE(centralOffset, end + 16);
  return bytes;
}

// Identify payload intervals for the two known synthetic, comment-free inputs.
// This is separate from the code being timed and only inspects fixed metadata.
function payloadIntervals(bytes) {
  const end = bytes.length - END_RECORD;
  assert.equal(bytes.readUInt32LE(end), 0x06054b50);
  const count = bytes.readUInt16LE(end + 10);
  let central = bytes.readUInt32LE(end + 16);
  const intervals = [];
  for (let index = 0; index < count; index += 1) {
    assert.equal(bytes.readUInt32LE(central), 0x02014b50);
    const compressed = bytes.readUInt32LE(central + 20);
    const local = bytes.readUInt32LE(central + 42);
    const start = local + LOCAL_HEADER + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
    if (compressed) intervals.push({ start, end: start + compressed });
    central += CENTRAL_HEADER
      + bytes.readUInt16LE(central + 28)
      + bytes.readUInt16LE(central + 30)
      + bytes.readUInt16LE(central + 32);
  }
  assert.equal(central, end);
  return intervals.sort((first, second) => first.start - second.start);
}

function measureReads(bytes, reads) {
  const payloads = payloadIntervals(bytes);
  let payload = 0;
  let bytesRead = 0;
  let maxReadBytes = 0;
  for (const read of reads.sort((first, second) => first.start - second.start)) {
    assert.ok(Number.isSafeInteger(read.start) && Number.isSafeInteger(read.end));
    assert.ok(0 <= read.start && read.start <= read.end && read.end <= bytes.length);
    const length = read.end - read.start;
    while (payload < payloads.length && payloads[payload].end <= read.start) payload += 1;
    if (length && payload < payloads.length) {
      assert.ok(read.end <= payloads[payload].start, "A ZIP read overlapped member data");
    }
    bytesRead += length;
    maxReadBytes = Math.max(maxReadBytes, length);
  }
  return { readCalls: reads.length, bytesRead, maxReadBytes };
}

async function inspectSample(bytes, rules, expectedEntries) {
  const reads = [];
  const file = {
    size: bytes.length,
    slice(start, end) {
      reads.push({ start, end });
      return {
        async arrayBuffer() {
          return bytes.buffer.slice(bytes.byteOffset + start, bytes.byteOffset + end);
        },
      };
    },
  };

  const start = performance.now();
  const result = await readZip(file);
  const rows = evaluate(rules, result, "en");
  const milliseconds = performance.now() - start;

  assert.equal(result.entries.length, expectedEntries);
  assert.ok(rows.every((row) => row.status !== "fail"), "Only passing metadata belongs in this benchmark");
  assert.ok(rows.some((row) => row.code === "content-integrity" && row.status === "unchecked"));
  return {
    entries: result.entries.length,
    archiveBytes: bytes.length,
    ...measureReads(bytes, reads),
    milliseconds,
  };
}

function median(samples) {
  const sorted = [...samples].sort((first, second) => first - second);
  return Number(sorted[Math.floor(sorted.length / 2)].toFixed(2));
}

function coldStart() {
  const source = 'require("./zip.js"); require("./rules.js");';
  const samples = [];
  for (let index = 0; index < RUNS; index += 1) {
    const start = performance.now();
    execFileSync(process.execPath, ["-e", source], { cwd: ROOT, stdio: "ignore" });
    samples.push(performance.now() - start);
  }
  return median(samples);
}

async function sampleMetrics(bytes, rules, expectedEntries) {
  const { milliseconds: warmup, ...footprint } = await inspectSample(bytes, rules, expectedEntries);
  assert.ok(warmup >= 0);
  const samples = [];
  for (let index = 0; index < RUNS; index += 1) {
    const { milliseconds, ...observed } = await inspectSample(bytes, rules, expectedEntries);
    assert.deepEqual(observed, footprint);
    samples.push(milliseconds);
  }
  return { ...footprint, medianMs: median(samples) };
}

async function main() {
  const environment = {
    platform: process.platform,
    architecture: process.arch,
    kernel: os.release(),
    node: process.version,
    processor: os.cpus()[0]?.model ?? "Unavailable",
  };
  if (process.platform === "darwin") {
    environment.macOS = execFileSync("/usr/bin/sw_vers", ["-productVersion"], { encoding: "utf8" }).trim();
  }

  const coldNodeAndModulesMedianMs = coldStart();
  const typical = await sampleMetrics(example("normal.zip"), readClassroomRules(), 3);
  const large = await sampleMetrics(largeArchive(), validateRules(largeRuleInput(), "en"), LARGE_ENTRIES);
  console.log(JSON.stringify({ environment, samplesPerCase: RUNS, coldNodeAndModulesMedianMs, typical, large }, null, 2));
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}

module.exports = { inspectSample, largeArchive, largeRuleInput, readClassroomRules };
