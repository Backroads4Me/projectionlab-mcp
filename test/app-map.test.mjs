// The ProjectionLab 5 app map: every labelled field resolves to a screen,
// help links are ProjectionLab help articles, ProjectionLab 4 names appear
// only as aliases, and the resource and find tool serve it through MCP.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

const {
  APP_MAP_PROJECTIONLAB_VERSION,
  APP_SCREENS,
  appFields,
  findInApp,
  renderAppMapMarkdown,
  screenForLocation,
} = await import("../dist/appMap.js");
const { UI_LABELS_V5 } = await import("../dist/dataModel.js");
const { registerAppMapResource } = await import("../dist/resources/appMap.js");
const { registerFindInAppTool } = await import("../dist/tools/findInApp.js");

// ProjectionLab 4.6 screen names that 5.0.0 renamed or removed.
const V4_NAMES = ["Current Finances", "Progress", "About You", "Unsecured Debts", "Priorities"];

test("every UI_LABELS_V5 location starts at a map screen", () => {
  for (const [scope, labels] of Object.entries(UI_LABELS_V5)) {
    for (const [path, [, location]] of Object.entries(labels)) {
      assert.ok(screenForLocation(location), `${scope}.${path}: no screen for "${location}"`);
    }
  }
  assert.equal(
    appFields().length,
    Object.values(UI_LABELS_V5).reduce((n, labels) => n + Object.keys(labels).length, 0),
  );
});

test("a location matches the longest screen name at a segment boundary", () => {
  assert.equal(screenForLocation("Plan > Accounts > account > Plan > Growth").id, "plan-accounts");
  assert.equal(screenForLocation("Plan overview > Estate Settings").id, "plan-overview");
  assert.equal(screenForLocation("Net Worth > History").id, "net-worth-history");
  assert.equal(screenForLocation("Plan Settings > Taxes"), undefined);
});

test("screen ids and names are unique", () => {
  assert.equal(new Set(APP_SCREENS.map((s) => s.id)).size, APP_SCREENS.length);
  assert.equal(new Set(APP_SCREENS.map((s) => s.name)).size, APP_SCREENS.length);
});

test("help links are ProjectionLab help articles the knowledge reference lists", () => {
  const knowledge = readFileSync(new URL("../src/resources/knowledge.ts", import.meta.url), "utf8");
  for (const screen of APP_SCREENS) {
    for (const url of screen.help ?? []) {
      assert.match(url, /^https:\/\/projectionlab\.com\/help\/[a-z0-9-]+$/, screen.id);
      assert.ok(knowledge.includes(url), `${screen.id}: ${url} is not in knowledge.ts`);
    }
  }
});

test("ProjectionLab 4 names appear only as aliases", () => {
  for (const screen of APP_SCREENS) {
    for (const text of [screen.name, screen.clickPath, screen.route ?? ""]) {
      for (const old of V4_NAMES) {
        assert.ok(!new RegExp(`\\b${old}\\b`).test(text), `${screen.id} uses "${old}" in "${text}"`);
      }
    }
  }
});

test("every screen has an evidence tag and a click path", () => {
  for (const screen of APP_SCREENS) {
    assert.ok(["bundle", "observed"].includes(screen.evidence), screen.id);
    assert.ok(screen.clickPath.length > 0, screen.id);
  }
});

test("findInApp ranks a field label, an old name and a data path", () => {
  const inflation = findInApp("Inflation Rate");
  assert.equal(inflation.screens[0].id, "plan-settings-rates");
  assert.equal(inflation.fields[0].path, "variables.inflation");

  assert.equal(findInApp("Unsecured Debts").screens[0].id, "net-worth");
  assert.equal(findInApp("priorities").screens[0].id, "plan-flows");
  assert.equal(findInApp("variables.estate.charityRate").fields[0].label, "Charitable Giving");
  assert.equal(findInApp("about you").screens[0].id, "household");
});

test("findInApp says so when nothing matches", () => {
  const result = findInApp("qqqzzz");
  assert.deepEqual(result.screens, []);
  assert.deepEqual(result.fields, []);
  assert.match(result.note, /projectionlab:\/\/app-map/);
});

test("the markdown map lists every screen and field", () => {
  const text = renderAppMapMarkdown();
  assert.ok(text.startsWith(`# ProjectionLab ${APP_MAP_PROJECTIONLAB_VERSION} App Map\n`));
  for (const screen of APP_SCREENS) assert.ok(text.includes(`### ${screen.name} [`), screen.id);
  for (const field of appFields()) assert.ok(text.includes(`(\`${field.path}\`)`), field.path);
  assert.doesNotMatch(text, /—/);
});

async function connect() {
  const server = new McpServer({ name: "test", version: "0.0.0" });
  registerAppMapResource(server);
  registerFindInAppTool(server);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "test-client", version: "0.0.0" });
  await client.connect(clientTransport);
  return client;
}

test("projectionlab://app-map and the find tool work through the MCP protocol", async () => {
  const client = await connect();
  const resource = await client.readResource({ uri: "projectionlab://app-map" });
  assert.ok(resource.contents[0].text.startsWith(`# ProjectionLab ${APP_MAP_PROJECTIONLAB_VERSION} App Map\n`));

  const { tools } = await client.listTools();
  const tool = tools.find((t) => t.name === "projectionlab_find_in_app");
  assert.equal(tool.annotations.readOnlyHint, true);
  assert.equal(tool.annotations.destructiveHint, false);

  const result = await client.callTool({
    name: "projectionlab_find_in_app",
    arguments: { query: "Filing Status" },
  });
  assert.equal(JSON.parse(result.content[0].text).screens[0].id, "plan-settings-tax");

  const empty = await client.callTool({
    name: "projectionlab_find_in_app",
    arguments: { query: "  " },
  });
  assert.equal(empty.isError, true);
  await client.close();
});
