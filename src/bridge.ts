import type { OutsideChanges } from "./outsideChanges.js";
import type { ApiContract } from "./layout.js";
import type { AppMethod, ReadStoresResult, SelectPlanResult, StoreSelection } from "./types/wire.js";
import type { ExportedData } from "./types/projectionlab.js";

export interface ConnectionStatus {
  browser: boolean;
  pageLoaded: boolean;
  apiAvailable: boolean;
  apiKeyValid: boolean;
  /** Connected executor's identity, "extension/<version>" or "bootstrap/<version>". */
  executor?: string;
  /** Plugin API contract the page offers (src/layout.ts), once the API is available. */
  apiContract?: ApiContract;
  errors: string[];
  /** Whether the connected executor allows edits (see EditAccess). */
  writesEnabled: boolean;
}

/**
 * Whether the connected executor allows writes: "enabled" while the
 * extension's Enable agent plan edits switch is on, "disabled" while it is
 * off, "unsupported" for an executor that has no switch (the console
 * bootstrap snippet, extension releases without it). Only "enabled" allows a
 * write; the extension also refuses writes in the browser while it is off.
 */
export type EditAccess = "enabled" | "disabled" | "unsupported";

/**
 * What a confirmed write reports about the app at the moment it wrote: the
 * active plan's projection revision and the Chance of Success run revision,
 * read in the page just before the write. Empty when the executor cannot
 * read the app's stores. Passed back to projectionlab_get_projection and
 * projectionlab_get_chance_of_success so they wait for a result that
 * reflects the write.
 *
 * `outsideChanges` lists what the user or another program changed in the
 * plans since this server last wrote them, or first read them, as found just
 * before the write. The write keeps those changes.
 */
export interface WriteContext {
  projection?: { planId: string; revision: number };
  chanceOfSuccessRunRevision?: number;
  outsideChanges?: OutsideChanges;
}

/** Compare and What If in the page, with the revisions a write would report. */
export interface AppBusy {
  comparing: boolean;
  whatIf: boolean;
  context: WriteContext;
}

/**
 * Surface for reaching window.projectionlabPluginAPI in a live ProjectionLab
 * page. Implemented by ExtensionBridge, which relays over a localhost
 * WebSocket to a browser extension or bootstrap snippet. Tools, resources,
 * prompts, and the snapshot manager depend only on this interface.
 */
export interface Bridge {
  checkConnection(): Promise<ConnectionStatus>;
  describePluginApi(): Promise<Record<string, string>>;
  /** The Plugin API contract the connected page offers, read fresh; a page
   * on a contract this server does not support is refused. */
  apiContract(): Promise<ApiContract>;
  /** The connected executor's edit access; connects to it first if needed. */
  editAccess(): Promise<EditAccess>;
  /** Full export, served from a short-lived cache unless `fresh` is true. */
  exportData(opts?: { fresh?: boolean }): Promise<ExportedData>;
  /*
   * Every write reads the page's Plugin API contract in the same
   * operation-chain entry as the write, so a write never lands on a page
   * that no longer offers ProjectionLab 5.
   */
  updateAccount(
    accountId: string,
    data: Record<string, unknown>,
    force: boolean | undefined,
  ): Promise<WriteContext | void>;
  restoreCurrentFinances(state: unknown): Promise<WriteContext | void>;
  restorePlans(plans: unknown[]): Promise<WriteContext | void>;
  /**
   * Writes `plans` unless a plan was added, removed, or saved since `read`
   * was taken, in which case it throws PLAN_CONFLICT and writes nothing. The
   * re-read and the write are atomic: no other operation runs between them.
   */
  restorePlansIfUnchanged(read: unknown[], plans: unknown[]): Promise<WriteContext | void>;
  restoreSettings(settings: unknown): Promise<WriteContext | void>;
  /**
   * One read of ProjectionLab's own results (src/types/wire.ts AppMethod),
   * with the API key added. Refused with EXECUTOR_OUTDATED when the
   * executor does not serve them. Each call is its own operation, so a
   * caller that polls lets other operations run between polls.
   */
  appRequest?(method: AppMethod, options?: Record<string, unknown>): Promise<unknown>;
  /**
   * Reads data-addressed slices of ProjectionLab's Pinia stores in one page
   * turn (`readStores`), with the API key added.
   */
  readStores?(select: StoreSelection[]): Promise<ReadStoresResult>;
  /** Whether the connected executor lists the `storeReads` feature. */
  supportsStoreReads?(): boolean;
  /** Switches the active plan open in ProjectionLab (`selectPlan`), with the API key added. */
  selectPlan?(planId: string): Promise<SelectPlanResult>;
  /** Compare and What If in the page, or null when they cannot be read. */
  appBusy?(): Promise<AppBusy | null>;
  invalidateCache(): void;
  close(): Promise<void>;
}

/**
 * The fields a confirmed write result carries from its WriteContext, so the
 * agent can pass them to the results tools. Empty when the page could not
 * be read.
 */
export function writeContextFields(context: WriteContext | void): WriteContext {
  if (!context) return {};
  return {
    ...(context.projection ? { projection: context.projection } : {}),
    ...(context.chanceOfSuccessRunRevision !== undefined
      ? { chanceOfSuccessRunRevision: context.chanceOfSuccessRunRevision }
      : {}),
    ...(context.outsideChanges ? { outsideChanges: context.outsideChanges } : {}),
  };
}
