import { ProjectionLabError } from "./errors.js";

/**
 * ProjectionLab keeps a feature's settings under the same key with a leading
 * underscore while the feature is switched off (`_rothConversions` on an
 * account event, `bondSettings._allocation`), so turning it back on restores
 * them. The app ignores those copies. `_meta` is ProjectionLab's own
 * bookkeeping, not a switched-off copy.
 */
export const SWITCHED_OFF_MEANING =
  'Keys starting with "_" (other than _meta) are switched-off copies: ProjectionLab ' +
  "keeps them so the feature can be turned back on. ProjectionLab ignores them, and " +
  "they say nothing about what the plan currently does. The active setting has the " +
  "same name without the underscore (for example rothConversions, not _rothConversions).";

/** Paths listed in one note before the rest are only counted. */
export const SWITCHED_OFF_PATH_LIMIT = 100;

export function isSwitchedOffKey(key: string): boolean {
  return key.startsWith("_") && key !== "_meta";
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Bracketed array indexes as dot segments, as pathPatch's normalizePath does. */
function pathSegments(path: string): string[] {
  return path.replace(/\[(0|[1-9]\d*)\]/g, ".$1").split(".");
}

function joinPath(prefix: string, key: string): string {
  return prefix ? `${prefix}.${key}` : key;
}

/**
 * The paths of every switched-off key in `value`, in document order. Array
 * items are addressed as `[n]`. A switched-off key is listed once, without
 * the keys inside it, and nothing under `_meta` is listed.
 */
export function findSwitchedOffPaths(value: unknown, prefix = ""): string[] {
  const found: string[] = [];
  const walk = (node: unknown, path: string): void => {
    if (Array.isArray(node)) {
      node.forEach((item, index) => walk(item, `${path}[${index}]`));
      return;
    }
    if (!isPlainObject(node)) return;
    for (const [key, child] of Object.entries(node)) {
      if (key === "_meta") continue;
      const childPath = joinPath(path, key);
      if (isSwitchedOffKey(key)) {
        found.push(childPath);
        continue;
      }
      walk(child, childPath);
    }
  };
  walk(value, prefix);
  return found;
}

export interface SwitchedOffNote {
  meaning: string;
  paths: string[];
  /** Present when more paths were found than `paths` lists. */
  totalPaths?: number;
}

/** The note a read tool adds when its data holds switched-off keys. */
export function switchedOffNoteFor(paths: string[]): SwitchedOffNote | undefined {
  if (paths.length === 0) return undefined;
  const listed = paths.slice(0, SWITCHED_OFF_PATH_LIMIT);
  return {
    meaning: SWITCHED_OFF_MEANING,
    paths: listed,
    ...(paths.length > listed.length ? { totalPaths: paths.length } : {}),
  };
}

/** `switchedOffNoteFor(findSwitchedOffPaths(value, prefix))`. */
export function switchedOffNote(
  value: unknown,
  prefix = "",
): SwitchedOffNote | undefined {
  return switchedOffNoteFor(findSwitchedOffPaths(value, prefix));
}

/** The path with every switched-off segment named by its active field. */
export function activePathFor(path: string): string {
  return path.replace(/(^|\.)_(?!meta(?:$|[.[]))/g, "$1");
}

export function switchedOffWriteError(paths: string[]): ProjectionLabError {
  const active = [...new Set(paths.map(activePathFor))];
  return new ProjectionLabError(
    "INVALID_INPUT",
    `Refusing to write switched-off ${paths.length === 1 ? "copy" : "copies"}: ${paths.join(", ")}. ${SWITCHED_OFF_MEANING}`,
    `Change the active ${active.length === 1 ? "field" : "fields"} instead: ${active.join(", ")}. ` +
      "If the feature is off, turn it on in ProjectionLab first.",
    { switchedOffPaths: paths, activePaths: active },
  );
}

/** Refuses a write path with a segment that starts with "_" (except _meta). */
export function assertNotSwitchedOffPath(path: string): void {
  if (pathSegments(path).some(isSwitchedOffKey)) {
    throw switchedOffWriteError([path]);
  }
}

/** Deep equality with object keys compared as sets; arrays keep their order. */
function sameValue(a: unknown, b: unknown): boolean {
  if (Array.isArray(a)) {
    return (
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, index) => sameValue(item, b[index]))
    );
  }
  if (isPlainObject(a)) {
    if (!isPlainObject(b)) return false;
    const keys = Object.keys(a);
    return (
      keys.length === Object.keys(b).length &&
      keys.every(
        (key) => Object.prototype.hasOwnProperty.call(b, key) && sameValue(a[key], b[key]),
      )
    );
  }
  return Object.is(a, b);
}

/**
 * Switched-off keys a write would add, change or remove when `after`
 * replaces `before`, as paths under `prefix`. A copy counts as removed when
 * the object holding it stays but loses it, including when a field above it
 * is deleted or set to a non-object value. An array item that is gone from
 * `after` takes its copies with it and is not listed: deleting an event is
 * not a write to its switched-off copies. Switched-off keys a payload carries
 * back unchanged, as a read returned them, are not listed, whatever the
 * order of their keys.
 */
export function changedSwitchedOffPaths(
  before: unknown,
  after: unknown,
  prefix = "",
): string[] {
  const changed: string[] = [];
  const walk = (b: unknown, a: unknown, path: string): void => {
    if (Array.isArray(a)) {
      const prior = Array.isArray(b) ? b : [];
      a.forEach((item, index) => {
        // Items with an id are matched by id, so reordering is no change.
        const id = isPlainObject(item) ? item.id : undefined;
        const match =
          id !== undefined
            ? prior.find((p) => isPlainObject(p) && p.id === id)
            : prior[index];
        walk(match, item, `${path}[${index}]`);
      });
      return;
    }
    if (!isPlainObject(a)) return;
    const prior = isPlainObject(b) ? b : {};
    const keys = new Set([...Object.keys(prior), ...Object.keys(a)]);
    for (const key of keys) {
      if (key === "_meta") continue;
      const childPath = joinPath(path, key);
      if (isSwitchedOffKey(key)) {
        const inAfter = Object.prototype.hasOwnProperty.call(a, key);
        const inBefore = Object.prototype.hasOwnProperty.call(prior, key);
        if (inAfter !== inBefore || (inAfter && !sameValue(prior[key], a[key]))) {
          changed.push(childPath);
        }
        continue;
      }
      const next = Object.prototype.hasOwnProperty.call(a, key) ? a[key] : undefined;
      if (next === undefined || next === null || typeof next !== "object") {
        // The field is deleted or replaced by a value that holds no copies.
        changed.push(...findSwitchedOffPaths(prior[key], childPath));
      } else {
        walk(prior[key], next, childPath);
      }
    }
  };
  walk(before, after, prefix);
  return changed;
}
