// The server and the extension each decide which wire methods only read. The
// two lists must agree: a method the server treats as a read but the
// extension treats as a write is refused in the browser while the switch is
// off, and the reverse lets the server send a write it means to hold back.
//
// Run: npm run build && node --test test/wire-lists.test.mjs

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const server = await import("../dist/types/wire.js");
const extension = await import("../extension/src/wire.js");
const appMap = await import("../dist/appMap.js");

test("the server and the extension list the same read methods and features", () => {
  assert.deepEqual([...server.READ_METHODS].sort(), [...extension.READ_METHODS].sort());
  assert.deepEqual([...server.EXECUTOR_FEATURES].sort(), [...extension.EXECUTOR_FEATURES].sort());
});

test("openScreen routes in src/storeReader.js match APP_SCREENS routes in src/appMap.ts", async () => {
  const readerSrc = await readFile(new URL("../src/storeReader.js", import.meta.url), "utf8");
  const routes = [...readerSrc.matchAll(/route:\s*"([^"]+)"/g)].map((m) => m[1]);
  assert.ok(routes.length >= 9, "expected openScreen routes in src/storeReader.js");
  for (const route of routes) {
    assert.ok(
      appMap.APP_SCREENS.some((s) => typeof s.route === "string" && (s.route === route || s.route.startsWith(`${route}/:`))),
      `openScreen route ${route} missing from APP_SCREENS`,
    );
  }
});

test("the server and the extension list the same app methods", () => {
  assert.deepEqual([...server.APP_METHODS].sort(), [...extension.APP_METHODS].sort());
});

test("src/storeReader.js and src/redact.ts carry one identical SECRET_KEY_PATTERN", async () => {
  const [redactSrc, readerSrc] = await Promise.all([
    readFile(new URL("../src/redact.ts", import.meta.url), "utf8"),
    readFile(new URL("../src/storeReader.js", import.meta.url), "utf8"),
  ]);
  const matchPattern = (source) => {
    const match = source.match(/const SECRET_KEY_PATTERN =\s*(\/[^\n]+\/[a-z]*);/);
    assert.ok(match, "SECRET_KEY_PATTERN literal not found");
    return match[1];
  };
  assert.equal(matchPattern(readerSrc), matchPattern(redactSrc));
});
