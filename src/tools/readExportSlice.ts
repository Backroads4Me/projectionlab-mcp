import { lstat, readFile } from "node:fs/promises";
import { basename, resolve, sep } from "node:path";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { errorResult, ProjectionLabError } from "../errors.js";
import { toJson } from "../json.js";
import { EXPORT_DIR } from "../largeOutput.js";
import { redactSecrets } from "../redact.js";

const EXPORT_ROOT = resolve(EXPORT_DIR);
const EXPORT_FILE_PATTERN = /^[a-z0-9._-]+\.json$/i;
const FORBIDDEN_SEGMENTS = new Set(["__proto__", "prototype", "constructor"]);

/** Reject any input that does not name a file directly in the exports folder. */
function exportFileFromInput(fileName: string): { base: string; path: string } {
  const requested = fileName.trim();
  const raw = resolve(EXPORT_ROOT, requested);
  if (raw === EXPORT_ROOT || !raw.startsWith(`${EXPORT_ROOT}${sep}`)) {
    throw new ProjectionLabError(
      "INVALID_INPUT",
      `"${fileName}" is outside the ProjectionLab exports folder`,
      `Pass a file name from the projectionlab_read_export_slice output or the filePath returned by a large tool result`,
    );
  }
  const base = basename(requested);
  if (!EXPORT_FILE_PATTERN.test(base)) {
    throw new ProjectionLabError(
      "INVALID_INPUT",
      `"${base}" is not a ProjectionLab JSON export file name`,
      "Export files are named like export-2026-01-01T00-00-00.000Z.json",
    );
  }
  const path = resolve(EXPORT_ROOT, base);
  if (path !== raw) {
    throw new ProjectionLabError(
      "INVALID_INPUT",
      `"${fileName}" is not a file directly in the ProjectionLab exports folder`,
      "Pass only the file name or the full filePath returned by the tool",
    );
  }
  return { base, path };
}

type PathSegment = string | number;

/** Parse a dot/bracket path such as documents.plans[0].expenses.events[0]. */
function parseJsonPath(path: string): PathSegment[] {
  const segments: PathSegment[] = [];
  let i = 0;
  let expectingSegment = true;

  const readKey = () => {
    const start = i;
    while (i < path.length && path[i] !== "." && path[i] !== "[") i++;
    if (i === start) {
      throw new ProjectionLabError(
        "INVALID_INPUT",
        `jsonPath "${path}" is malformed`,
        'Use a dot/bracket path such as "documents.plans[0].expenses.events[0]"',
      );
    }
    segments.push(path.slice(start, i));
    expectingSegment = false;
  };

  while (i < path.length) {
    const char = path[i];
    if (char === ".") {
      if (expectingSegment) {
        throw new ProjectionLabError(
          "INVALID_INPUT",
          `jsonPath "${path}" has an empty segment`,
          'Use a dot/bracket path such as "documents.plans[0].expenses.events[0]"',
        );
      }
      i++;
      if (i >= path.length || path[i] === "." || path[i] === "[") {
        throw new ProjectionLabError(
          "INVALID_INPUT",
          `jsonPath "${path}" is malformed`,
          'Use a dot/bracket path such as "documents.plans[0].expenses.events[0]"',
        );
      }
      expectingSegment = true;
      continue;
    }
    if (char === "[") {
      const end = path.indexOf("]", i + 1);
      if (end === -1) {
        throw new ProjectionLabError(
          "INVALID_INPUT",
          `jsonPath "${path}" has an unclosed bracket`,
          'Use a dot/bracket path such as "documents.plans[0].expenses.events[0]"',
        );
      }
      const inside = path.slice(i + 1, end).trim();
      if (inside.length === 0) {
        throw new ProjectionLabError(
          "INVALID_INPUT",
          `jsonPath "${path}" has an empty bracket segment`,
          'Use a dot/bracket path such as "documents.plans[0].expenses.events[0]"',
        );
      }
      let segment: PathSegment;
      if (
        (inside.startsWith('"') && inside.endsWith('"')) ||
        (inside.startsWith("'") && inside.endsWith("'"))
      ) {
        segment = inside.slice(1, -1);
      } else if (/^\d+$/.test(inside)) {
        segment = Number(inside);
      } else {
        segment = inside;
      }
      segments.push(segment);
      expectingSegment = false;
      i = end + 1;
      if (i < path.length && path[i] !== "." && path[i] !== "[") {
        throw new ProjectionLabError(
          "INVALID_INPUT",
          `jsonPath "${path}" is malformed after "]"`,
          'Use a dot/bracket path such as "documents.plans[0].expenses.events[0]"',
        );
      }
      continue;
    }
    readKey();
  }

  if (segments.length === 0 || expectingSegment) {
    throw new ProjectionLabError(
      "INVALID_INPUT",
      `jsonPath "${path}" is empty or incomplete`,
      'Use a dot/bracket path such as "documents.plans[0].expenses.events[0]"',
    );
  }
  return segments;
}

/** Traverse only own properties, refusing prototype-related names. */
function selectJsonPath(
  root: unknown,
  path: string,
  fileName: string,
): unknown {
  const segments = parseJsonPath(path);
  let current: unknown = root;
  const walked: PathSegment[] = [];
  for (const segment of segments) {
    const name = String(segment);
    if (FORBIDDEN_SEGMENTS.has(name)) {
      throw new ProjectionLabError(
        "INVALID_INPUT",
        `jsonPath "${path}" may not read "${name}"`,
        "Only ordinary own properties of the exported JSON can be read",
      );
    }
    const at = walked.length === 0 ? "(root)" : walked.join(".");
    if (current === null || typeof current !== "object") {
      throw new ProjectionLabError(
        "INVALID_INPUT",
        `jsonPath "${path}" was not found in "${fileName}"`,
        `"${at}" is not an object or array, so it has no "${name}"`,
      );
    }
    if (Array.isArray(current)) {
      const index =
        typeof segment === "number"
          ? segment
          : /^\d+$/.test(name)
            ? Number(name)
            : Number.NaN;
      if (!Number.isInteger(index) || index < 0 || !Object.hasOwn(current, index)) {
        throw new ProjectionLabError(
          "INVALID_INPUT",
          `jsonPath "${path}" was not found in "${fileName}"`,
          `"${at}" has no array index "${name}"`,
        );
      }
      current = current[index];
    } else {
      if (!Object.hasOwn(current, segment as PropertyKey)) {
        const available = Object.keys(current).slice(0, 12);
        throw new ProjectionLabError(
          "INVALID_INPUT",
          `jsonPath "${path}" was not found in "${fileName}"`,
          `"${at}" has no property "${name}"${available.length > 0 ? `; available: ${available.join(", ")}` : ""}`,
        );
      }
      current = (current as Record<PropertyKey, unknown>)[segment as PropertyKey];
    }
    walked.push(segment);
  }
  return current;
}

async function readExportFile(path: string, base: string): Promise<string> {
  let info;
  try {
    info = await lstat(path);
  } catch {
    throw new ProjectionLabError(
      "INVALID_INPUT",
      `No ProjectionLab export named "${base}" exists`,
      `List the files in ${EXPORT_ROOT} or pass the exact file name from the tool that spilled the output`,
    );
  }
  if (info.isSymbolicLink() || !info.isFile()) {
    throw new ProjectionLabError(
      "INVALID_INPUT",
      `"${base}" is not a regular export file`,
      "Symbolic links and directories are not read; use the real export file",
    );
  }
  return readFile(path, "utf8");
}

export function registerReadExportSliceTool(server: McpServer) {
  server.registerTool(
    "projectionlab_read_export_slice",
    {
      title: "Read Spilled Export Slice",
      description:
        "Reads a character slice of a spilled ProjectionLab export JSON file, or of one JSON sub-path in it. " +
        "Works without local filesystem access: pass the fileName (or full filePath) returned by a large tool " +
        "result, optionally a dot/bracket jsonPath such as documents.plans[0], then offset and limit. Only files " +
        "directly inside the exports folder are read; symlinks, other extensions and paths outside it are refused. " +
        "jsonPath selections are redacted and serialized as JSON before the slice is taken.",
      inputSchema: {
        fileName: z
          .string()
          .trim()
          .min(1)
          .describe(
            "The bare export file name (export-...json) or the full filePath returned by a large tool result",
          ),
        jsonPath: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe(
            'Optional dot/bracket path into the JSON, e.g. "documents.plans[0].expenses.events[0]"',
          ),
        offset: z
          .number()
          .int()
          .min(0)
          .default(0)
          .describe("Character offset into the resulting text"),
        limit: z
          .number()
          .int()
          .min(1000)
          .max(80_000)
          .default(40_000)
          .describe("Maximum characters to return, from 1000 to 80000"),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ fileName, jsonPath, offset, limit }) => {
      try {
        const { base, path } = exportFileFromInput(fileName);
        const raw = await readExportFile(path, base);
        let text = raw;
        if (jsonPath !== undefined) {
          let parsed: unknown;
          try {
            parsed = JSON.parse(raw);
          } catch (err) {
            throw new ProjectionLabError(
              "INVALID_INPUT",
              `"${base}" is not valid JSON, so jsonPath cannot be used`,
              "Read it with offset and limit without jsonPath, or check the export file",
            );
          }
          const selected = selectJsonPath(parsed, jsonPath, base);
          text = toJson(redactSecrets(selected, { byName: true }));
        }
        const totalLength = text.length;
        const returned = text.slice(offset, offset + limit);
        return {
          content: [
            {
              type: "text",
              text: toJson({
                fileName: base,
                totalLength,
                offset,
                returnedLength: returned.length,
                hasMore: offset + returned.length < totalLength,
                ...(jsonPath !== undefined ? { jsonPath } : {}),
                text: returned,
              }),
            },
          ],
        };
      } catch (err) {
        return errorResult(err);
      }
    },
  );
}
