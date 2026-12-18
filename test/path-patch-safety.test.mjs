// pathPatch refuses overlapping paths separated by hyphenated siblings and
// whole-object replacements that would erase or mistype nested fields, while
// still allowing ProjectionLab's polymorphic timing objects to switch variants.

import assert from "node:assert/strict";
import test from "node:test";

process.env.PL_API_KEY = "test-api-key";
process.env.LOG_LEVEL = "error";

const { applyExistingPathChanges } = await import("../dist/pathPatch.js");

const CONTEXT = {
  label: "plan setting",
  discoveryTool: "projectionlab_get_plan_settings",
  example: "variables.inflation",
};

function apply(data, incoming) {
  return applyExistingPathChanges(data, incoming, CONTEXT);
}

test("overlapping paths separated by a hyphenated sibling are refused", () => {
  assert.throws(
    () =>
      apply(
        { a: 1, "a-b": 2, aValue: { c: 3 } },
        { a: 10, "a-b": 20, "a.c": 30 },
      ),
    { code: "INVALID_INPUT", message: /Overlapping plan setting paths "a" and "a\.c"/ },
  );
});

test("replacing a non-empty object with an empty object is refused", () => {
  assert.throws(
    () => apply({ estate: { stepUpBasis: false, value: 100 } }, { estate: {} }),
    { code: "INVALID_INPUT", message: /empty object/ },
  );
});

test("whole-object replacement refuses a mistyped nested leaf", () => {
  assert.throws(
    () =>
      apply(
        { estate: { stepUpBasis: false, value: 100 } },
        { estate: { stepUpBasis: "yes", value: 100 } },
      ),
    {
      code: "INVALID_INPUT",
      message: /estate\.stepUpBasis" expects boolean, received string/,
    },
  );
});

test("whole-object replacement refuses omitting existing sibling fields", () => {
  assert.throws(
    () =>
      apply(
        { estate: { stepUpBasis: false, value: 100 } },
        { estate: { stepUpBasis: true } },
      ),
    { code: "INVALID_INPUT", message: /drop or omit existing sibling fields: value/ },
  );
});

test("a type-discriminated timing object may switch variants", () => {
  const { updated } = apply(
    { start: { type: "milestone", value: "retirement", modifier: "include" } },
    { start: { type: "lifeExpectancy", personId: "me" } },
  );
  assert.deepEqual(updated.start, { type: "lifeExpectancy", personId: "me" });
});

test("a timing modifier may change between a string and a number", () => {
  const { updated } = apply(
    { start: { type: "milestone", value: "retirement", modifier: "include" } },
    { start: { type: "milestone", value: "retirement", modifier: -1 } },
  );
  assert.deepEqual(updated.start, {
    type: "milestone",
    value: "retirement",
    modifier: -1,
  });
});
