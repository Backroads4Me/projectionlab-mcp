// Every path a ProjectionLab 5 plan or the account settings store has a data
// model entry.
//
// test/fixtures/v5-plan-paths.txt lists `scope|path` pairs: the paths found in
// ProjectionLab 5 plans, the paths the app writes only once a setting is
// turned on, and the account-level settings the settings survey recorded. It
// holds key names only. Array items and id-keyed maps appear as
// `*`, and a switched-off copy keeps its leading underscore.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { matchDataModelField } from "../dist/dataModel.js";

const fixture = new URL("./fixtures/v5-plan-paths.txt", import.meta.url);
const pairs = readFileSync(fixture, "utf8")
  .split("\n")
  .map((line) => line.trim())
  .filter((line) => line && !line.startsWith("#"))
  .map((line) => line.split("|"));

/**
 * A path is covered by an entry for itself or for one of its ancestors (an
 * entry for `rothConversionStrategy.start` covers `rothConversionStrategy.start.type`).
 * A switched-off copy is covered by its active field's entry.
 */
function coveringEntry(scope, path) {
  const active = path.replace(/(^|\.)_(?!meta(?:$|\.))/g, "$1");
  const segments = active.split(".");
  for (let length = segments.length; length > 0; length--) {
    const prefix = segments.slice(0, length).join(".");
    const field =
      matchDataModelField(scope, prefix) ??
      matchDataModelField(scope, prefix.replace(/\*/g, "0"));
    if (field) return field;
  }
  return undefined;
}

test("the path fixture is not empty and holds no values", () => {
  assert.ok(pairs.length > 400, `only ${pairs.length} paths in the fixture`);
  for (const pair of pairs) {
    assert.equal(pair.length, 2, `malformed line: ${pair.join("|")}`);
    assert.match(pair[1], /^[A-Za-z0-9_*%/.-]+$/, `unexpected path: ${pair[1]}`);
  }
});

test("every ProjectionLab 5 stored path has a data model entry", () => {
  const missing = pairs
    .filter(([scope, path]) => !coveringEntry(scope, path))
    .map(([scope, path]) => `${scope}|${path}`);
  assert.deepEqual(missing, [], `paths without a data model entry:\n${missing.join("\n")}`);
});

test("every covering entry has a description", () => {
  for (const [scope, path] of pairs) {
    const field = coveringEntry(scope, path);
    assert.ok(field?.description, `${scope}|${path} has no description`);
  }
});
