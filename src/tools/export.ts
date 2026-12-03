import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Bridge } from "../bridge.js";
import { errorResult } from "../errors.js";
import { toJson } from "../json.js";
import { redactSecrets } from "../redact.js";
import { textOrFile } from "../largeOutput.js";
import { exportPlanNames } from "../plans.js";
import { SWITCHED_OFF_TOOL_NOTE, switchedOffField } from "./getPlan.js";

export function registerExportTool(server: McpServer, bridge: Bridge) {
  server.registerTool(
    "projectionlab_export_data",
    {
      title: "Export Data",
      description:
        "Export the complete current state from ProjectionLab as a JSON object: plans, current " +
        "finances, settings, and account history, in ProjectionLab 5's documents envelope. " +
        "This is the primary source of truth. " +
        "WARNING: the full export is very large; results over the inline limit are saved " +
        "to a file and a pointer is returned. " +
        "Prefer projectionlab_get_plan or projectionlab_get_plan_section for targeted access. " +
        "Write tools snapshot automatically, so a manual pre-write export is NOT required. " +
        "The data is ProjectionLab's backup exactly as stored. " +
        SWITCHED_OFF_TOOL_NOTE +
        " For an export saved to a file, the note is in the pointer and covers the whole file.",
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: true,
      },
    },
    async () => {
      try {
        // Exports are read-only artifacts (file + inline), never used to
        // restore, so redact aggressively (literal key + secret-named fields).
        const data = redactSecrets(await bridge.exportData(), { byName: true });
        const json = toJson(data);

        const planNames = exportPlanNames(data);
        // The whole export is scanned before any file is written, so a
        // pointer's note covers the full data. The data itself is unchanged.
        const offField = switchedOffField(data);
        const text = await textOrFile(json, "export", { planNames, ...offField });
        const inlined = text === json;

        return {
          content: [
            { type: "text", text },
            ...(inlined && offField.switchedOffKeys
              ? [{ type: "text" as const, text: toJson(offField) }]
              : []),
          ],
        };
      } catch (err) {
        return errorResult(err);
      }
    },
  );
}
