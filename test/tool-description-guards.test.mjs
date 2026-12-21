import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const ROOT_DIR = fileURLToPath(new URL("..", import.meta.url));

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

async function fetchLiveTools() {
  const tempHome = mkdtempSync(join(tmpdir(), "plmcp-desc-guards-"));
  const port = await getFreePort();
  const proc = spawn(process.execPath, [join(ROOT_DIR, "dist", "index.js")], {
    stdio: ["pipe", "pipe", "pipe"],
    env: {
      ...process.env,
      HOME: tempHome,
      PL_API_KEY: "test-guard-key",
      PL_WS_PORT: String(port),
      PL_WS_TOKEN: "test-guard-token-1234567890",
      PL_SNAPSHOT_DIR: join(tempHome, "snapshots"),
      PL_UPDATE_CHECK: "false",
      LOG_LEVEL: "error",
    },
  });

  try {
    const tools = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Timed out waiting for tools/list")), 8000);
      let buf = "";
      proc.on("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
      proc.stdout.on("data", (chunk) => {
        buf += chunk.toString();
        const lines = buf.split("\n");
        buf = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.trim()) continue;
          const msg = JSON.parse(line);
          if (msg.id === 1) {
            proc.stdin.write(
              JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n",
            );
            proc.stdin.write(
              JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }) + "\n",
            );
          } else if (msg.id === 2) {
            clearTimeout(timer);
            resolve(msg.result?.tools ?? []);
          }
        }
      });
      proc.stdin.write(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2024-11-05",
            capabilities: {},
            clientInfo: { name: "tool-description-guards", version: "1.0.0" },
          },
        }) + "\n",
      );
    });
    return new Map(tools.map((tool) => [tool.name, tool]));
  } finally {
    proc.stdin.end();
    proc.kill();
    rmSync(tempHome, { recursive: true, force: true });
  }
}

const TOOLS = await fetchLiveTools();

function paramDesc(toolName, paramName) {
  const tool = TOOLS.get(toolName);
  assert.ok(tool, `missing tool ${toolName}`);
  const prop = tool.inputSchema?.properties?.[paramName];
  assert.ok(prop, `${toolName} missing inputSchema property ${paramName}`);
  assert.equal(typeof prop.description, "string", `${toolName}.${paramName} missing description`);
  return prop.description;
}

test("live server registers every tool in src/tools and matches setup doc tool counts", () => {
  const definedInSource = new Set(
    readdirSync(join(ROOT_DIR, "src", "tools"))
      .filter((file) => file.endsWith(".ts"))
      .flatMap((file) => [
        ...readFileSync(join(ROOT_DIR, "src", "tools", file), "utf8").matchAll(
          /registerTool\(\s*"(projectionlab_[a-z_]+)"/g,
        ),
      ])
      .map(([, name]) => name),
  );

  assert.deepEqual([...TOOLS.keys()].sort(), [...definedInSource].sort());

  for (const [name, tool] of TOOLS) {
    assert.equal(typeof tool.description, "string", name);
    assert.ok(tool.description.length > 0, name);
    assert.ok(tool.annotations, `${name} missing annotations`);
  }

  for (const docFile of ["SETUP-FOR-AGENTS.md", "MANUAL-SETUP.md", "REFERENCE.md"]) {
    const content = readFileSync(join(ROOT_DIR, docFile), "utf8");
    const match = /registers (\d+) tools/.exec(content);
    assert.ok(match, `${docFile} must mention the registered tool count`);
    assert.equal(
      Number(match[1]),
      TOOLS.size,
      `${docFile} tool count (${match[1]}) does not match live server (${TOOLS.size})`,
    );
  }
});

test("app-action tools keep explicit user-consent and side-effect guards", () => {
  const selectDesc = TOOLS.get("projectionlab_select_plan").description;
  assert.match(selectDesc, /resets any unsaved in-session Chance of Success results/);
  assert.match(selectDesc, /switch plans only when the user asks/);

  const runDesc = TOOLS.get("projectionlab_run_chance_of_success").description;
  assert.match(runDesc, /replaces the previous results/);
  assert.match(runDesc, /works with plan edits off/i);
  assert.match(runDesc, /no confirm step/i);
  assert.match(runDesc, /only when the user asks/);
});

test("check_connection and get_summary keep session-start, non-projection, and outputSchema guards", () => {
  const conn = TOOLS.get("projectionlab_check_connection");
  assert.ok(conn.outputSchema, "check_connection keeps outputSchema");
  assert.match(conn.description, /Call this first in every session/);
  assert.match(conn.description, /writesEnabled/);
  assert.match(conn.description, /projectionlab:\/\/guide/);

  const summary = TOOLS.get("projectionlab_get_summary");
  assert.ok(summary.outputSchema, "get_summary keeps outputSchema");
  assert.match(summary.description, /not a projected outcome/);
  assert.match(summary.description, /must not be used to judge a plan change's impact/);
  assert.match(
    JSON.stringify(summary.outputSchema),
    /not projected ending net worth/,
  );
});

test("results and report tools keep attribution, selector, seed, polling, print-link, and privacy guards", () => {
  const projDesc = TOOLS.get("projectionlab_get_projection").description;
  assert.match(projDesc, /ProjectionLab computes every figure/);
  assert.match(projDesc, /Opens the plan overview/i);
  assert.match(projDesc, /Relay `summary` as written/);
  assert.match(projDesc, /attribute every figure to ProjectionLab/);
  const fieldsDesc = paramDesc("projectionlab_get_projection", "fields");
  assert.match(fieldsDesc, /"selector:"/);
  assert.match(fieldsDesc, /subsidies\.acaSubsidies/);
  assert.match(fieldsDesc, /filerVariables\.total\.irmaaMagi/);

  const cosDesc = TOOLS.get("projectionlab_get_chance_of_success").description;
  assert.match(cosDesc, /Relay `summary` as written/);
  assert.match(cosDesc, /attribute every figure to ProjectionLab/);
  assert.match(cosDesc, /polling for a fresh run/i);
  assert.match(cosDesc, /afterRunRevision/);
  assert.match(cosDesc, /runRevision/);
  assert.match(cosDesc, /Automatic/);
  assert.match(cosDesc, /Custom Seed/);
  assert.match(cosDesc, /New Sequences Each Run/);

  for (const name of [
    "projectionlab_get_settings_report",
    "projectionlab_get_plan_report",
  ]) {
    const desc = TOOLS.get(name).description;
    assert.match(desc, /file:\/\/ link/, name);
    assert.match(desc, /Present the report to the user as returned/, name);
    assert.match(desc, /never send it anywhere outside the conversation/, name);
  }
  assert.match(
    TOOLS.get("projectionlab_get_plan_report").description,
    /no projections or Chance of Success/,
  );
});

test("every write, restore, and rollback tool states dry-run, confirm, and snapshot rules in prose", () => {
  const mutating = [
    "projectionlab_update_account",
    "projectionlab_update_account_balances",
    "projectionlab_update_plan_section",
    "projectionlab_update_plan_event",
    "projectionlab_add_plan_event",
    "projectionlab_remove_plan_event",
    "projectionlab_update_plan_settings",
    "projectionlab_clone_plan",
    "projectionlab_delete_plan",
    "projectionlab_restore_plans",
    "projectionlab_restore_current_finances",
    "projectionlab_restore_settings",
    "projectionlab_rollback",
  ];

  for (const name of mutating) {
    const { description } = TOOLS.get(name);
    assert.match(description, /dry[- ]run|preview/i, `${name} description must state dry-run/preview`);
    assert.match(description, /confirm|confirmed/i, `${name} description must mention confirm`);
    assert.match(description, /snapshot/i, `${name} description must state pre-write snapshot protection`);

    const confirmText = paramDesc(name, "confirm");
    assert.match(confirmText, /true/i, `${name}.confirm must explain true`);
    assert.match(confirmText, /dry[- ]run|preview/i, `${name}.confirm must explain false default`);
  }
});

test("domain-specific write, diff, partial-matching, and history guards stay accurate", () => {
  const settingsDesc = TOOLS.get("projectionlab_update_plan_settings").description;
  assert.match(settingsDesc, /Unknown paths, JSON type changes, and disallowed values are refused/);
  assert.match(settingsDesc, /not null-clearable/);
  assert.match(paramDesc("projectionlab_update_plan_settings", "changes"), /0\.22/);

  const diffDesc = TOOLS.get("projectionlab_diff").description;
  assert.match(diffDesc, /Current Finances/);
  assert.match(diffDesc, /name plus occurrence/);
  const diffSectionDesc = paramDesc("projectionlab_diff", "section");
  assert.doesNotMatch(diffSectionDesc, /planA\/planB/);

  assert.match(paramDesc("projectionlab_add_plan_event", "start"), /Omit to keep the type's default/);
  assert.match(paramDesc("projectionlab_add_plan_event", "pathChanges"), /JSON types/);
  assert.match(paramDesc("projectionlab_add_plan_event", "pathChanges"), /benchmarkAmount/);

  assert.match(TOOLS.get("projectionlab_update_plan_section").description, /expectedPlanVersion/);
  assert.match(TOOLS.get("projectionlab_update_plan_section").description, /projectionlab_update_account/);
  assert.match(TOOLS.get("projectionlab_update_plan_event").description, /projectionlab_update_account/);

  for (const name of [
    "projectionlab_get_plan",
    "projectionlab_get_plan_section",
    "projectionlab_get_plan_settings",
    "projectionlab_get_settings_report",
    "projectionlab_get_plan_report",
    "projectionlab_update_plan_section",
    "projectionlab_update_plan_event",
    "projectionlab_add_plan_event",
    "projectionlab_update_plan_settings",
    "projectionlab_diff",
  ]) {
    assert.match(
      paramDesc(name, "planIdentifier"),
      /partial/i,
      `${name}.planIdentifier must document unique partial name matching`,
    );
  }

  const listChangesDesc = TOOLS.get("projectionlab_list_changes").description;
  assert.match(
    listChangesDesc,
    /undoing one change also undoes every later write to the same section/,
  );
  assert.match(listChangesDesc, /dry run until confirm is true/);
});
