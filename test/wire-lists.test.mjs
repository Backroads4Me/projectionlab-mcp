// The server and the extension each decide which wire methods only read. The
// two lists must agree: a method the server treats as a read but the
// extension treats as a write is refused in the browser while the switch is
// off, and the reverse lets the server send a write it means to hold back.
//
// Run: npm run build && node --test test/wire-lists.test.mjs

import assert from "node:assert/strict";
import test from "node:test";

const server = await import("../dist/types/wire.js");
const extension = await import("../extension/src/wire.js");

test("the server and the extension list the same read methods", () => {
  assert.deepEqual([...server.READ_METHODS].sort(), [...extension.READ_METHODS].sort());
});

test("the server and the extension list the same app methods", () => {
  assert.deepEqual([...server.APP_METHODS].sort(), [...extension.APP_METHODS].sort());
});
