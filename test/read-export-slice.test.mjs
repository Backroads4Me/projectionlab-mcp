// projectionlab_read_export_slice reads only files directly in the exports
// folder, by character offset/limit or by a redacted JSON sub-path.

import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.PL_API_KEY = "test-api-key";
process.env.HOME = mkdtempSync(join(tmpdir(), "plmcp-slice-home-"));
process.env.LOG_LEVEL = "error";

const { registerReadExportSliceTool } = await import(
  "../dist/tools/readExportSlice.js"
);
const { EXPORT_DIR } = await import("../dist/largeOutput.js");

mkdirSync(EXPORT_DIR, { recursive: true });

const FILE = "export-2026-01-01T00-00-00.000Z.json";
const payload = {
  documents: {
    plans: [
      {
        id: "p1",
        name: "Main",
        notes: "x".repeat(3000),
        apiKey: "abc123",
        secret: "test-api-key inside text",
      },
    ],
  },
};
const raw = JSON.stringify(payload);
writeFileSync(join(EXPORT_DIR, FILE), raw);

function tool() {
  const map = new Map();
  const server = {
    registerTool(name, definition, handler) {
      map.set(name, { definition, handler });
    },
  };
  registerReadExportSliceTool(server);
  const entry = map.get("projectionlab_read_export_slice");
  const call = async (args) => {
    const result = await entry.handler({ offset: 0, limit: 40_000, ...args });
    return {
      result,
      body: result.isError ? undefined : JSON.parse(result.content[0].text),
      error: result.isError ? JSON.parse(result.content[0].text) : undefined,
    };
  };
  return { entry, call };
}

test("reads an export by offset and limit, and accepts the full filePath", async () => {
  const { call } = tool();
  const byOffset = await call({ fileName: FILE, offset: 100, limit: 1000 });
  assert.equal(byOffset.body.fileName, FILE);
  assert.equal(byOffset.body.totalLength, raw.length);
  assert.equal(byOffset.body.offset, 100);
  assert.equal(byOffset.body.returnedLength, 1000);
  assert.equal(byOffset.body.hasMore, true);
  assert.equal(byOffset.body.text, raw.slice(100, 1100));
  assert.equal(byOffset.body.jsonPath, undefined);

  const byPath = await call({ fileName: join(EXPORT_DIR, FILE), offset: raw.length - 5 });
  assert.equal(byPath.body.fileName, FILE);
  assert.equal(byPath.body.returnedLength, 5);
  assert.equal(byPath.body.hasMore, false);
  assert.equal(byPath.body.text, raw.slice(-5));

  const pastEnd = await call({ fileName: FILE, offset: raw.length + 10 });
  assert.equal(pastEnd.body.returnedLength, 0);
  assert.equal(pastEnd.body.hasMore, false);
  assert.equal(pastEnd.body.text, "");
});

test("selects a JSON path, redacts secret-named fields and the API key, and slices it", async () => {
  const { call } = tool();
  const full = await call({ fileName: FILE, jsonPath: "documents.plans[0]" });
  assert.equal(full.body.jsonPath, "documents.plans[0]");
  assert.equal(full.body.hasMore, false);
  const selected = JSON.parse(full.body.text);
  assert.equal(selected.id, "p1");
  assert.equal(selected.name, "Main");
  assert.equal(selected.apiKey, "[REDACTED]");
  assert.equal(selected.secret, "[REDACTED]");
  assert.equal(selected.notes.length, 3000);
  assert.doesNotMatch(full.body.text, /test-api-key/);

  const partial = await call({
    fileName: FILE,
    jsonPath: "documents.plans[0]",
    offset: 10,
    limit: 1000,
  });
  assert.equal(partial.body.totalLength, full.body.totalLength);
  assert.equal(partial.body.returnedLength, 1000);
  assert.equal(partial.body.hasMore, true);
  assert.equal(partial.body.text, full.body.text.slice(10, 1010));

  const index = await call({ fileName: FILE, jsonPath: "documents.plans[0].name" });
  assert.equal(index.body.text, '"Main"');
});

test("refuses paths outside the exports folder, symlinks, non-JSON names and missing files", async () => {
  const { call } = tool();
  const snapshots = join(process.env.HOME, ".projectionlab-mcp", "snapshots");
  mkdirSync(snapshots, { recursive: true });
  writeFileSync(join(snapshots, "snap.json"), '{"outside":true}');
  const outside = await call({ fileName: "../snapshots/snap.json" });
  assert.equal(outside.error.error, "INVALID_INPUT");
  assert.match(outside.error.message, /outside the ProjectionLab exports folder/);

  const absolute = await call({ fileName: join(snapshots, "snap.json") });
  assert.equal(absolute.error.error, "INVALID_INPUT");

  const symlink = "linked.json";
  symlinkSync(join(EXPORT_DIR, FILE), join(EXPORT_DIR, symlink));
  const linked = await call({ fileName: symlink });
  assert.equal(linked.error.error, "INVALID_INPUT");
  assert.match(linked.error.message, /not a regular export file|Symbolic links/);

  writeFileSync(join(EXPORT_DIR, "notes.txt"), "plain text");
  const wrongExtension = await call({ fileName: "notes.txt" });
  assert.equal(wrongExtension.error.error, "INVALID_INPUT");
  assert.match(wrongExtension.error.message, /not a ProjectionLab JSON export file name/);

  const missing = await call({ fileName: "export-missing.json" });
  assert.equal(missing.error.error, "INVALID_INPUT");
  assert.match(missing.error.message, /No ProjectionLab export named/);

  const nested = await call({ fileName: "nested/export.json" });
  assert.equal(nested.error.error, "INVALID_INPUT");
});

test("refuses invalid JSON paths and prototype names", async () => {
  const { call } = tool();
  for (const jsonPath of [
    "__proto__",
    "documents.plans[0].constructor",
    "documents.plans[0].prototype",
    "documents.plans[99]",
    "documents.plans[0",
    "documents..plans",
    "documents.plans[0].missing",
  ]) {
    const result = await call({ fileName: FILE, jsonPath });
    assert.equal(result.error.error, "INVALID_INPUT", jsonPath);
  }

  const plain = "plain text, not json";
  writeFileSync(join(EXPORT_DIR, "plain.json"), plain);
  const notJson = await call({ fileName: "plain.json", jsonPath: "documents" });
  assert.equal(notJson.error.error, "INVALID_INPUT");
  const rawOk = await call({ fileName: "plain.json" });
  assert.equal(rawOk.body.text, plain);
});

test("annotations mark the reader as read-only and local", () => {
  const { entry } = tool();
  assert.equal(entry.definition.annotations.readOnlyHint, true);
  assert.equal(entry.definition.annotations.destructiveHint, false);
  assert.equal(entry.definition.annotations.idempotentHint, true);
  assert.equal(entry.definition.annotations.openWorldHint, false);
});
