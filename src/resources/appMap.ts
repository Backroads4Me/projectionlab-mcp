import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { APP_MAP_PROJECTIONLAB_VERSION, renderAppMapMarkdown } from "../appMap.js";

export function registerAppMapResource(server: McpServer) {
  server.registerResource(
    "app-map",
    "projectionlab://app-map",
    {
      title: "ProjectionLab App Map",
      description:
        `Where things are in the ProjectionLab ${APP_MAP_PROJECTIONLAB_VERSION} web app: ` +
        "every screen's name, click path, route, contents, the plan data it edits, its help " +
        "articles, and the labelled fields on it. Read this to tell the user where to look " +
        "or click.",
      mimeType: "text/markdown",
    },
    async (uri) => ({
      contents: [{ uri: uri.href, text: renderAppMapMarkdown(), mimeType: "text/markdown" }],
    }),
  );
}
