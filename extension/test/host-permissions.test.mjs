// The tab lookup and both manifests name the same hosts: the main app is a
// required host permission, Early Access is optional, so adding it never asks
// existing users to approve new access on update.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { APP_URL_PATTERN, EARLY_ACCESS_URL_PATTERN, pickProjectionLabTab, tabPatternsFor } from "../src/wire.js";

const manifests = ["manifest.json", "manifest.firefox.json"].map((name) => [
  name,
  JSON.parse(readFileSync(new URL(`../${name}`, import.meta.url), "utf8")),
]);

test("without Early Access the tab lookup names only the main app", () => {
  assert.deepEqual(tabPatternsFor(false), ["https://app.projectionlab.com/*"]);
});

test("with Early Access allowed the tab lookup adds ea.projectionlab.com", () => {
  assert.deepEqual(tabPatternsFor(true), ["https://app.projectionlab.com/*", "https://ea.projectionlab.com/*"]);
});

for (const [name, manifest] of manifests) {
  test(`${name} requires only the main app and makes Early Access optional`, () => {
    assert.deepEqual(manifest.host_permissions, [APP_URL_PATTERN]);
    assert.deepEqual(manifest.optional_host_permissions, [EARLY_ACCESS_URL_PATTERN]);
  });
}

test("pickProjectionLabTab prefers a ready active tab in the focused window and falls back safely", () => {
  assert.equal(pickProjectionLabTab(undefined), undefined);
  assert.equal(pickProjectionLabTab([]), undefined);
  const inactiveReady = { id: 1, windowId: 10, active: false, status: "complete", discarded: false };
  const loadingActive = { id: 2, windowId: 20, active: true, status: "loading", discarded: false };
  const discardedActive = { id: 3, windowId: 20, active: true, status: "complete", discarded: true };
  const otherWinActive = { id: 4, windowId: 10, active: true, status: "complete", discarded: false };
  const focusedActive = { id: 5, windowId: 20, active: true, status: "complete", discarded: false };
  assert.equal(pickProjectionLabTab([otherWinActive, focusedActive], 20), focusedActive);
  assert.equal(pickProjectionLabTab([loadingActive, discardedActive, otherWinActive], 20), otherWinActive);
  assert.equal(pickProjectionLabTab([loadingActive, inactiveReady], 20), inactiveReady);
  assert.equal(pickProjectionLabTab([loadingActive]), loadingActive);
  assert.equal(pickProjectionLabTab([{ id: 6, active: false }, { id: 7, active: true }]).id, 7);
});
