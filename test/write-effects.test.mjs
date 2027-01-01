// What a confirmed write reports beyond the change itself: the projection
// before and after it (includeEffects), and what someone else changed in the
// plans since the last write. Every figure is made up.
//
// Run: npm run build && node --test test/write-effects.test.mjs

import assert from "node:assert/strict";
import test from "node:test";

process.env.LOG_LEVEL = "error";
process.env.PL_API_KEY = "test-api-key";

const { compareProjections, effectsField, readEffectsBaseline } = await import("../dist/writeEffects.js");
const { outsideChanges } = await import("../dist/outsideChanges.js");

const PLAN = { id: "plan_a", name: "Sample plan" };
const year = (y, extra = {}) => ({
  year: y, income: 100, taxes: 10, shortfall: 0,
  "subsidies.acaMagi": [], "subsidies.acaSubsidies": [], "income.rothConversions": [], ...extra,
});
const read = (overrides = {}) => ({
  plan: PLAN,
  route: "/plan/overview",
  revision: 4,
  allFeatures: true,
  dollars: "today",
  outcome: { status: "succeeded" },
  finalNetWorth: 2000.4,
  years: [year(2030, { income: 0 }), year(2030), year(2031)],
  ...overrides,
});

function bridgeOf({ revision = () => 4, active = PLAN, projection = () => read(), planScreen = true } = {}) {
  const calls = [];
  return {
    calls,
    async appRequest(method) {
      calls.push(method);
      if (method === "appState") {
        return {
          route: "/plan/overview",
          planScreen,
          dialogOpen: false,
          comparing: false,
          whatIf: false,
          activePlan: active,
          projection: { present: true, revision: revision(), allFeatures: true },
          monteCarlo: {},
        };
      }
      if (method === "getProjection") return projection();
      throw new Error(`unexpected ${method}`);
    },
  };
}

test("only the figures that moved are listed, by year, with category items added up", () => {
  const magi = (a, b, subsidy = 7) => ({
    "subsidies.acaMagi": [{ id: "x", amount: a }, { id: "y", amount: b }],
    "subsidies.acaSubsidies": [{ id: "s", amount: subsidy }],
  });
  // 2032 has no subsidy, so its ACA MAGI is left out.
  const before = read({ years: [year(2030, magi(20, 5)), year(2031, magi(20, 5)), year(2032, magi(20, 5, 0))] });
  const after = read({
    finalNetWorth: 1900,
    years: [year(2030, magi(20, 5)), year(2031, { ...magi(40, 5), taxes: 14 }), year(2032, magi(90, 5, 0))],
  });
  const effects = compareProjections(before, after);
  assert.equal(effects.available, true);
  assert.equal(effects.source, "ProjectionLab");
  assert.deepEqual(effects.finalNetWorth, { before: 2000, after: 1900 });
  assert.deepEqual(effects.changed, {
    taxes: { totalBefore: 30, totalAfter: 34, years: [{ year: 2031, before: 10, after: 14 }] },
    acaMagi: { totalBefore: 50, totalAfter: 70, years: [{ year: 2031, before: 25, after: 45 }] },
  });
  assert.deepEqual(effects.unchanged, ["income", "shortfall", "acaSubsidies", "rothConversions"]);
});

test("the years that moved most are kept and the rest counted", () => {
  const rows = (delta) => Array.from({ length: 12 }, (_, i) => year(2030 + i, { taxes: 10 + delta * (i + 1) }));
  const { changed } = compareProjections(read({ years: rows(0) }), read({ years: rows(1) }));
  assert.deepEqual(changed.taxes.years.map((entry) => entry.year), [2034, 2035, 2036, 2037, 2038, 2039, 2040, 2041]);
  assert.equal(changed.taxes.omittedYears, 4);
});

test("effects come from a run newer than the write", async () => {
  let revision = 4;
  const bridge = bridgeOf({
    revision: () => revision,
    projection: () => read({ revision, finalNetWorth: revision === 4 ? 2000 : 2500 }),
  });
  const baseline = await readEffectsBaseline(bridge, "plan_a");
  setTimeout(() => { revision = 5; }, 400);
  const { effects } = await effectsField(bridge, baseline, { projection: { planId: "plan_a", revision: 4 } });
  assert.deepEqual(effects.finalNetWorth, { before: 2000, after: 2500 });
});

test("a projection that cannot be read gives a reason and never fails the write", async () => {
  const closed = await readEffectsBaseline(bridgeOf({ active: { id: "plan_b", name: "Other plan" } }), "plan_a");
  const { effects } = await effectsField(bridgeOf(), closed, undefined);
  assert.equal(effects.available, false);
  assert.match(effects.reason, /Other plan/);

  const broken = { async appRequest() { throw new Error("page went away test-api-key"); } };
  assert.deepEqual(await readEffectsBaseline(broken, "plan_a"), { reason: "page went away [REDACTED]" });

  const gated = await readEffectsBaseline(bridgeOf({ projection: () => read({ allFeatures: false }) }), "plan_a");
  assert.match(gated.reason, /features/);

  const baseline = await readEffectsBaseline(bridgeOf(), "plan_a");
  const after = await effectsField(broken, baseline, undefined);
  assert.equal(after.effects.available, false);
  assert.match(after.effects.reason, /write is saved.*page went away/);

  assert.deepEqual(await effectsField(bridgeOf(), undefined, undefined), {});
});

const plan = (overrides = {}) => ({
  id: "plan_a",
  name: "Sample plan",
  lastUpdated: 1,
  endAge: 90,
  expenses: { events: [{ id: "e1", name: "Car", amount: 50 }, { id: "e2", name: "Boat", amount: 9 }] },
  variables: { inflation: 2 },
  ...overrides,
});

test("outside changes name the plan, item and values, and ignore computed fields", () => {
  assert.equal(outsideChanges([plan()], [plan({ lastUpdated: 2, simKey: "k" })]), undefined);
  assert.equal(outsideChanges([plan()], [{ ...plan(), id: "plan_new" }]), undefined, "no shared plan");
  const result = outsideChanges(
    [plan()],
    [plan({
      endAge: 95,
      expenses: { events: [{ id: "e1", name: "Car", amount: 100 }, { id: "e3", name: "Dock", amount: 1 }] },
      variables: { inflation: 3 },
    })],
  );
  const where = { planId: "plan_a", planName: "Sample plan" };
  assert.deepEqual(result, {
    changes: [
      { ...where, section: "settings", change: "changed", fields: { endAge: "90 → 95" } },
      { ...where, section: "expenses", item: "Dock", change: "added" },
      { ...where, section: "expenses", item: "Boat", change: "removed" },
      { ...where, section: "expenses", item: "Car", change: "changed", fields: { amount: "50 → 100" } },
      { ...where, section: "variables", change: "changed", fields: { inflation: "2 → 3" } },
    ],
  });
});

test("outside changes past the cap are counted", () => {
  const events = (n, amount) => ({ events: Array.from({ length: n }, (_, i) => ({ id: `e${i}`, name: `E${i}`, amount })) });
  const result = outsideChanges([plan({ expenses: events(30, 1) })], [plan({ expenses: events(30, 2) })]);
  assert.equal(result.changes.length, 20);
  assert.ok(result.omitted >= 10);
});

test("figures the extension cannot read are named, not called unchanged", () => {
  const old = () => read({ years: [year(2030, { "subsidies.acaMagi": null, "subsidies.acaSubsidies": null, "income.rothConversions": null })] });
  const effects = compareProjections(old(), old());
  assert.deepEqual(effects.unchanged, ["income", "taxes", "shortfall"]);
  assert.deepEqual(effects.notReadable, ["acaMagi", "acaSubsidies", "rothConversions"]);
});

test("added and removed plans are outside changes, and secrets are hidden", () => {
  const other = { id: "plan_b", name: "Other" };
  const added = outsideChanges([plan()], [plan(), other]);
  assert.deepEqual(added.changes, [{ planId: "plan_b", planName: "Other", section: "plan", change: "added" }]);
  assert.equal(outsideChanges([plan(), other], [plan()]).changes[0].change, "removed");
  const leaked = outsideChanges([plan()], [plan({ note: "x test-api-key y" })]);
  assert.doesNotMatch(JSON.stringify(leaked), /test-api-key/);
});
