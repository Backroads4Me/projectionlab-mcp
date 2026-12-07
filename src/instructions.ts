import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** The agent guide shipped with the package (skills/projectionlab/SKILL.md). */
export const GUIDE_PATH = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "skills",
  "projectionlab",
  "SKILL.md",
);

/** The guide's Markdown body, without its YAML frontmatter. */
export function readGuide(): string {
  const text = readFileSync(GUIDE_PATH, "utf8");
  return text.replace(/^---\n[\s\S]*?\n---\n+/, "");
}

/**
 * Sent to every MCP host in the initialize result. Hosts that surface server
 * instructions give these to the model; the full guide is the
 * `projectionlab://guide` resource and the bundled skill.
 */
export const SERVER_INSTRUCTIONS = `ProjectionLab MCP: reads and edits the user's ProjectionLab retirement plan through their logged-in browser tab.

- Call projectionlab_check_connection first in every session. If any check fails, read the resource projectionlab://guide and walk the user through the fix one step at a time. If it returns notices, relay each one to the user once, in plain words, with the steps it gives; for an available server update, ask whether they want to update now. Then carry on with their request; do not repeat them later in the session and do not refuse to work because of them.
- Writes are disabled unless the user turns on "Enable agent plan edits" in the browser extension's options; it takes effect at once, with no restart. Every write tool is a dry run unless confirm: true is passed. Each write result carries a plain-language summary field naming the plan, the item, and the old and new values: relay it to the user as written, never the JSON, and confirm only the specific change they approved. Confirmed changes are snapshotted and can be undone with projectionlab_rollback.
- Change the plan only when the user explicitly asks.
- Plan figures are private: never send them outside the conversation. Never reveal PL_API_KEY or the WebSocket token.
- ProjectionLab computes every projection and Chance of Success figure; the server never calculates one. projectionlab_get_projection and projectionlab_get_chance_of_success read ProjectionLab's results for the plan open in the app (projectionlab_get_projection may open the plan screen when needed), projectionlab_select_plan switches which plan is open, and projectionlab_run_chance_of_success starts a run. projectionlab_select_plan and projectionlab_run_chance_of_success change app state in the tab with plan edits off and no confirm step (switching plans resets any unsaved in-session Chance of Success results for the previous plan, and starting a run replaces the previous run's results), so call them only when the user asks. Attribute every figure to ProjectionLab and relay each result's summary.
- The tools read ProjectionLab's backup export: a field being present does not mean the app uses it, and a write that stored a value does not prove the app acts on it. Check a change's effect with the results tools, or in the ProjectionLab UI for results they do not read.
- ProjectionLab is the authority on every figure it computes. Read those figures with the results tools, or ask the user to read them in the app; never present your own number in place of one. You may calculate or estimate to guide the user, labeled as an estimate, and suggest plan changes to try; whether a change helps is settled by ProjectionLab's results after it is made, on a clone or with the user's approval. Do not recommend specific securities, funds or products; the user decides.
- More context: the resource projectionlab://knowledge explains retirement and tax concepts and indexes ProjectionLab's help articles; projectionlab_find_in_app gives the screen and click path for anything you tell the user to look at in the app; projectionlab_get_plan_report and projectionlab_get_settings_report give a readable review of a plan's inputs and settings.`;
