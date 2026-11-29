import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { APP_MAP_PROJECTIONLAB_VERSION, findInApp } from "../appMap.js";
import { errorResult } from "../errors.js";
import { toJson } from "../json.js";

export function registerFindInAppTool(server: McpServer) {
  server.registerTool(
    "projectionlab_find_in_app",
    {
      title: "Find in App",
      description:
        `Finds where something is in the ProjectionLab ${APP_MAP_PROJECTIONLAB_VERSION} web app. ` +
        "Give a screen, setting, field label, data path or older name (for example " +
        '"inflation", "Filing Status", "Unsecured Debts", "variables.estate.charityRate"). ' +
        "Returns matching screens (name, click path, route, what it holds, the plan data it " +
        "edits, help articles, evidence tag) and labelled fields (label, data path, location), " +
        "best first. Needs no browser connection. projectionlab://app-map has the whole map.",
      inputSchema: {
        query: z.string().trim().min(1).max(200).describe("What to find: a word, label, path or name."),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    async ({ query }) => {
      try {
        return { content: [{ type: "text", text: toJson(findInApp(query)) }] };
      } catch (err) {
        return errorResult(err);
      }
    },
  );
}
