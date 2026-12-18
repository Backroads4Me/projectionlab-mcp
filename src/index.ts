#!/usr/bin/env node

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { config } from "./config.js";
import { ExtensionBridge } from "./extensionBridge.js";
import { registerBootstrapTool } from "./tools/bootstrap.js";
import { SnapshotManager } from "./snapshot.js";
import { log } from "./logger.js";
import { redactSecrets } from "./redact.js";
import { updateCheck } from "./updateCheck.js";
import { SERVER_INSTRUCTIONS } from "./instructions.js";
import { VERSION } from "./version.js";

// Tools
import { registerConnectionTool } from "./tools/connection.js";
import { registerExportTool } from "./tools/export.js";
import { registerSchemaTool } from "./tools/schema.js";
import { registerSummaryTool } from "./tools/summary.js";
import { registerGetPlanTool } from "./tools/getPlan.js";
import { registerGetPlanSectionTool } from "./tools/getPlanSection.js";
import { registerGetPlanSettingsTool } from "./tools/getPlanSettings.js";
import { registerSettingsReportTool } from "./tools/settingsReport.js";
import { registerPlanReportTool } from "./tools/planReport.js";
import { registerGetCurrentFinancesTool } from "./tools/getCurrentFinances.js";
import { registerAuditPlanTool } from "./tools/auditPlan.js";
import { registerReadExportSliceTool } from "./tools/readExportSlice.js";
import { registerDiffTool } from "./tools/diff.js";
import { registerUpdateAccountTool } from "./tools/updateAccount.js";
import { registerUpdateAccountBalancesTool } from "./tools/updateAccountBalances.js";
import { registerUpdatePlanSectionTool } from "./tools/updatePlanSection.js";
import { registerUpdatePlanEventTool } from "./tools/updatePlanEvent.js";
import { registerAddPlanEventTool } from "./tools/addPlanEvent.js";
import { registerRemovePlanEventTool } from "./tools/removePlanEvent.js";
import { registerClonePlanTool } from "./tools/clonePlan.js";
import { registerDeletePlanTool } from "./tools/deletePlan.js";
import { registerUpdatePlanSettingsTool } from "./tools/updatePlanSettings.js";
import { registerRestoreTools } from "./tools/restore.js";
import { registerSnapshotTools } from "./tools/snapshots.js";
import { registerFindInAppTool } from "./tools/findInApp.js";
import { registerProjectionTools } from "./tools/projection.js";
import { registerSelectPlanTool } from "./tools/selectPlan.js";
import { registerListChangesTool } from "./tools/listChanges.js";

// Resources
import { registerPlanDataResource } from "./resources/planData.js";
import { registerSummaryResource } from "./resources/summary.js";
import { registerKnowledgeResource } from "./resources/knowledge.js";
import { registerGuideResource } from "./resources/guide.js";
import { registerDataModelResource } from "./resources/dataModel.js";
import { registerAppMapResource } from "./resources/appMap.js";

// Prompts
import { registerPrompts } from "./prompts/index.js";

async function main() {
  const server = new McpServer(
    {
      name: "projectionlab",
      version: VERSION,
    },
    {
      capabilities: {
        logging: {},
        resources: {},
        tools: {},
      },
      instructions: SERVER_INSTRUCTIONS,
    },
  );

  const bridge = new ExtensionBridge();
  // Fire-and-forget registry lookup; startup never waits on the network.
  updateCheck.start();
  registerBootstrapTool(server, bridge);
  const snapshots = new SnapshotManager();

  // Register read tools
  registerConnectionTool(server, bridge);
  registerExportTool(server, bridge);
  registerSchemaTool(server, bridge);
  registerSummaryTool(server, bridge);
  registerGetPlanTool(server, bridge);
  registerGetPlanSectionTool(server, bridge);
  registerGetPlanSettingsTool(server, bridge);
  registerSettingsReportTool(server, bridge);
  registerPlanReportTool(server, bridge);
  registerGetCurrentFinancesTool(server, bridge);
  registerAuditPlanTool(server, bridge);
  registerReadExportSliceTool(server);
  // Compares snapshots against each other or against the live export, so it
  // needs the snapshot manager but never writes to it.
  registerDiffTool(server, bridge, snapshots);
  // Answers from the built-in app map; needs no browser.
  registerFindInAppTool(server);
  // Read ProjectionLab's own results from the user's tab, switch the active
  // plan, and start its runs; they change no plan data, so they sit outside
  // the edits switch.
  registerProjectionTools(server, bridge);
  registerSelectPlanTool(server, bridge);

  // Register write tools
  registerUpdateAccountTool(server, bridge, snapshots);
  registerUpdateAccountBalancesTool(server, bridge, snapshots);
  registerUpdatePlanSectionTool(server, bridge, snapshots);
  registerUpdatePlanEventTool(server, bridge, snapshots);
  registerAddPlanEventTool(server, bridge, snapshots);
  registerRemovePlanEventTool(server, bridge, snapshots);
  registerUpdatePlanSettingsTool(server, bridge, snapshots);
  registerClonePlanTool(server, bridge, snapshots);
  registerDeletePlanTool(server, bridge, snapshots);
  registerRestoreTools(server, bridge, snapshots);

  // Register snapshot/rollback tools
  registerSnapshotTools(server, bridge, snapshots);
  // Lists the confirmed writes from the saved backups alone, so it takes the
  // snapshot manager and no bridge: it works with no browser connected.
  registerListChangesTool(server, snapshots);

  // Register resources
  registerPlanDataResource(server, bridge);
  registerSummaryResource(server, bridge);
  registerKnowledgeResource(server);
  registerGuideResource(server);
  registerDataModelResource(server);
  registerAppMapResource(server);

  // Register prompts
  registerPrompts(server, bridge);

  log.info("server", `WebSocket port: ${config.wsPort}`);
  log.info("server", `Snapshot dir: ${config.snapshotDir}`);

  // Graceful shutdown
  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info("server", "Shutting down...");
    await bridge.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  // stdin EOF means the MCP host is gone; the SDK's stdio transport does not
  // act on it, so without this the process would linger and keep holding the
  // WebSocket port. Exiting releases it for the next session's server.
  process.stdin.on("end", () => {
    void shutdown();
  });

  // Connect stdio transport
  const transport = new StdioServerTransport();
  await server.connect(transport);
  log.info("server", "ProjectionLab MCP server running on stdio");
}

main().catch((err: unknown) => {
  // The one console call outside the logger. An Error's stack can carry a
  // message built from request data, so the text is scrubbed the same way
  // every logged line is before it reaches stderr.
  const text = err instanceof Error ? err.stack || err.message || String(err) : String(err);
  console.error("Fatal error:", redactSecrets(text));
  process.exit(1);
});
