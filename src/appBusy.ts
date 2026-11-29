import { ProjectionLabError } from "./errors.js";

/** The refusal for a write while Compare or What If is on (design 2.4). */
export function appBusyWriteError(whatIf: boolean): ProjectionLabError {
  const mode = whatIf ? "What If" : "Compare";
  return new ProjectionLabError(
    "APP_BUSY",
    `ProjectionLab is in ${mode} mode, and plan changes are refused while it is on. Nothing was written.`,
    `Ask the user to finish ${mode} in ProjectionLab (keep, save or revert its changes, or close it), then try again.`,
  );
}
