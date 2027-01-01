// The compact yearly table of projectionlab_get_projection. Figures are made up.
//
// Run: npm run build && node --test test/projection-table.test.mjs

import assert from "node:assert/strict";
import test from "node:test";

const { projectionTable } = await import("../dist/projectionTable.js");

const item = (id, name, type, amount, section = "me") => ({ id, name, type, section, amount });

test("line items become columns, with joint halves added and absent years 0", () => {
  const table = projectionTable([
    {
      year: 2030, age: 60, spouseAge: null, netWorth: 1234.56, effectiveTaxRate: 0.123456,
      "netWorth.*": [item("h", "House", "real-estate", 500), item("h", "House", "real-estate", 500, "spouse"), item("i", "IRA", "ira", 234.56)],
    },
    {
      year: 2031, age: 61, spouseAge: null, netWorth: 900, effectiveTaxRate: null,
      "netWorth.*": [item("h", "House", "real-estate", 1000), item("loan::h", "House Mortgage", "debt", -100), item("z", "Empty", "ira", 0)],
    },
  ]);
  assert.deepEqual(table.columns, [
    "year", "age", "netWorth", "effectiveTaxRate", "netWorth: House", "netWorth: IRA", "netWorth: House Mortgage",
  ]);
  assert.deepEqual(table.rows, [
    [2030, 60, 1235, 0.1235, 1000, 235, 0],
    [2031, 61, 900, null, 1000, 0, -100],
  ]);
});

test("items that share a name are told apart", () => {
  const { columns } = projectionTable([
    { year: 2030, "income.*": [item("a", "Work", "salary", 1), item("b", "Work", "bonus", 1), item("c", "Pay", "salary", 1), item("d", "Pay", "salary", 1)] },
  ]);
  assert.deepEqual(columns, ["year", "income: Work (salary)", "income: Work (bonus)", "income: Pay (c)", "income: Pay (d)"]);
});

test("a field with no items or an object value stays one column", () => {
  const table = projectionTable([{ year: 2030, spouseAge: 50, "income.*": [], endingValues: { a: 1 } }]);
  assert.deepEqual(table, { columns: ["year", "spouseAge", "income.*", "endingValues"], rows: [[2030, 50, [], { a: 1 }]] });
  assert.deepEqual(projectionTable([]), { columns: [], rows: [] });
});

test("items without an id are kept apart by type, and secret-named fields are hidden", () => {
  const table = projectionTable([
    { year: 2030, token: "abc", "income.*": [item(null, "Work", "salary", 1), item(null, "Work", "bonus", 2)] },
  ]);
  assert.deepEqual(table.columns, ["year", "token", "income: Work (salary)", "income: Work (bonus)"]);
  assert.deepEqual(table.rows, [[2030, "[REDACTED]", 1, 2]]);
});
