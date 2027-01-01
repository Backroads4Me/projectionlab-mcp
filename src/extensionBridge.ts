import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { WebSocketServer, WebSocket } from "ws";
import { readAppBusy as readAppBusyState } from "./appResults.js";
import { buildBootstrapSnippet } from "./bootstrap.js";
import type { AppBusy, Bridge, ConnectionStatus, EditAccess, WriteContext } from "./bridge.js";
import { config, USER_ENV_FILE } from "./config.js";
import { appBusyWriteError } from "./appBusy.js";
import { editsDisabledError } from "./editAccess.js";
import { ProjectionLabError } from "./errors.js";
import {
  contractFromVersion,
  exportSections,
  projectionLab4Error,
  writeNotSupportedError,
  writeSupported,
  type ApiContract,
} from "./layout.js";
import { log } from "./logger.js";
import { outsideChanges } from "./outsideChanges.js";
import { planChanges, planConflictError } from "./planVersion.js";
import { redactSecrets } from "./redact.js";
import type { ExportedData } from "./types/projectionlab.js";
import { VERSION } from "./version.js";
import {
  CLOSE_CODES,
  HEARTBEAT_INTERVAL_MS,
  MIN_EXTENSION_VERSION,
  PROTOCOL_VERSION,
  READ_METHODS,
  type AppMethod,
  type ClientFrame,
  type HelloFeature,
  type PlanRef,
  type ReadStoresResult,
  type RequestFrame,
  type ResponseFrame,
  type SelectPlanResult,
  type StoreSelection,
  type WireErrorCode,
  type WireMethod,
} from "./types/wire.js";

/** ProjectionLab's own app origins: the main app and Early Access, where
 * accounts that join Early Access try changes before the main app has them. */
const PROJECTIONLAB_ORIGINS = ["https://app.projectionlab.com", "https://ea.projectionlab.com"];

/** Origins allowed to open the WebSocket. Extensions plus the PL app itself
 * (Tier 0 bootstrap snippet runs in page context, so the browser sends the
 * app origin): either ProjectionLab origin, or the one PL_APP_URL names.
 * Sockets with no Origin header (native clients, e.g. the fake test
 * executor) are allowed; the hello token still gates them. */
function originAllowed(origin: string | undefined): boolean {
  if (!origin) return true;
  return (
    origin.startsWith("chrome-extension://") ||
    origin.startsWith("moz-extension://") ||
    PROJECTIONLAB_ORIGINS.includes(origin) ||
    origin === new URL(config.appUrl).origin
  );
}

/** Capabilities advertised by a connected executor's hello frame. */
interface ExecutorCapabilities {
  guardsApiVersion: boolean;
  appResults: boolean;
  storeReads: boolean;
  selectPlan: boolean;
  editAccess: EditAccess;
}

function isPlanRef(value: unknown): value is PlanRef {
  return (
    !!value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    typeof (value as PlanRef).id === "string" &&
    typeof (value as PlanRef).name === "string"
  );
}

function parseSelectPlanResult(raw: unknown): SelectPlanResult | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const candidate = raw as Partial<SelectPlanResult>;
  if (
    typeof candidate.switched !== "boolean" ||
    !isPlanRef(candidate.previousPlan) ||
    !isPlanRef(candidate.activePlan) ||
    (candidate.route !== null && typeof candidate.route !== "string")
  ) {
    return null;
  }
  return {
    switched: candidate.switched,
    previousPlan: candidate.previousPlan,
    activePlan: candidate.activePlan,
    route: candidate.route,
  };
}

/** One connection-check error line: code, message, then suggestion. The
 * message may already end in a period (the extension's messages do), so the
 * separator adds one only when it is missing. */
function statusLine(err: ProjectionLabError): string {
  const message = /[.!?]$/.test(err.message) ? err.message : `${err.message}.`;
  return `${err.code}: ${message} ${err.suggestion}`;
}

const HELLO_TIMEOUT_MS = 5_000;
/** Bytes a connection may send before the server accepts its hello or
 * yield. A hello frame is a few hundred bytes; the cap stops an
 * unauthenticated peer from making the server buffer a large frame (ws
 * allows 100 MiB by default). It also covers a socket that is being closed
 * for a refused origin, token, or protocol, since ws keeps reading frames
 * while the close handshake runs. */
const MAX_PRE_HELLO_BYTES = 64 * 1024;
/** How often to retry the WebSocket port while another instance holds it. */
const PORT_RETRY_MS = 3_000;
/** After the holder yields, how long and how often to retry the bind. The
 * extension reconnects about 2 seconds after an ordinary close, so the port
 * must be bound well before then. */
const TAKEOVER_BIND_MS = 2_000;
const TAKEOVER_RETRY_MS = 100;
/** After taking the port over, how long an operation waits for the executor
 * to reconnect (the extension retries at about 2, 6, then 14 seconds). */
const EXECUTOR_WAIT_MS = 15_000;
/** How long to wait for the holder to yield. The holder first finishes its
 * queued operations, each of which can take up to REQUEST_TIMEOUT_MS. */
const YIELD_TIMEOUT_MS = 75_000;
/** How long the holder has to answer the WebSocket upgrade on a yield socket.
 * A process that does not is not projectionlab-mcp. */
const YIELD_HANDSHAKE_MS = 5_000;
/** How many times one operation asks for the port. Another waiting instance
 * can win the bind after a yield; the next round asks that instance. */
const TAKEOVER_ROUNDS = 3;

/** Why a yield request got no port: the holder refused it (4001), did not
 * release the port within YIELD_TIMEOUT_MS, or does not speak WebSocket. */
type YieldFailure = "refused" | "slow" | "foreign";
const EXTENSION_HELP =
  "Install the MCP Bridge for ProjectionLab extension from the Chrome Web Store " +
  "(https://chromewebstore.google.com/detail/mcp-bridge-for-projection/njgjmcihabchffonldcgfjiocjalpoaf) " +
  "or Firefox Add-ons (https://addons.mozilla.org/en-US/firefox/addon/mcp-bridge-for-projectionlab/); " +
  "the store keeps it up to date. Then enter the token from " +
  "~/.projectionlab-mcp/ws-token on its options page, and open https://app.projectionlab.com. " +
  "An account on ProjectionLab Early Access runs at https://ea.projectionlab.com instead: " +
  "press Allow ea.projectionlab.com on the extension's options page, then open that site. " +
  "Or call projectionlab_get_bootstrap and paste the snippet into the ProjectionLab tab's console. " +
  "Install the extension from one source only: an unpacked copy alongside a store copy leaves the " +
  "browser with two extensions competing for the server's single connection, and one of them stands by.";
const REQUEST_TIMEOUT_MS = 60_000;

interface Pending {
  resolve: (result: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

/** Parses one text frame. Returns null unless it is a JSON object: valid JSON
 * such as `null` or `42` has no `type` to read. */
function parseFrame(raw: unknown): ClientFrame | null {
  try {
    const frame: unknown = JSON.parse(String(raw));
    return frame && typeof frame === "object" ? (frame as ClientFrame) : null;
  } catch {
    return null;
  }
}

/** What a write's request is checked against: the raw Plugin API version
 * assertWriteSupported read, and the socket it was read on. */
interface WriteGuard {
  apiVersion: unknown;
  socket: WebSocket;
}

function contractChangedError(message: string): ProjectionLabError {
  return new ProjectionLabError(
    "CONTRACT_CHANGED",
    message,
    "The ProjectionLab page changed between the version check and the write. Nothing was written. Run projectionlab_check_connection, then retry.",
  );
}

/** Best-effort chmod; a file the process does not own keeps its mode. */
function restrictMode(path: string, mode: number): void {
  try {
    chmodSync(path, mode);
  } catch {
    // Not the owner, or a filesystem without POSIX modes.
  }
}

/** The plans of an export, or null for one whose layout is not ProjectionLab's. */
function plansOf(data: ExportedData): unknown[] | null {
  try {
    return exportSections(data).plans;
  } catch {
    return null;
  }
}

export class ExtensionBridge implements Bridge {
  private wss: WebSocketServer | null = null;
  private conn: WebSocket | null = null;
  private connExecutor = "";
  private connInstanceId = "";
  /** Whether the connected executor honors RequestFrame.expectApiVersion. */
  private connGuardsApiVersion = false;
  /** Whether the connected executor serves the AppMethod reads. */
  private connAppResults = false;
  /** Whether the connected executor serves readStores and the two actions. */
  private connStoreReads = false;
  /** Whether the connected executor serves selectPlan in the page. */
  private connSelectPlan = false;
  private connEditAccess: EditAccess = "unsupported";
  private readonly pending = new Map<string, Pending>();
  /** Random per instance, so request ids never repeat across server
   * restarts or between instances: an executor that still holds a request
   * from an earlier server would otherwise drop a new one with the same id. */
  private readonly idPrefix = randomBytes(6).toString("base64url");
  private nextId = 1;
  private heartbeat: NodeJS.Timeout | null = null;
  private awaitingPong = false;
  private readonly token: string;
  private portBusy = false;
  private retryTimer: NodeJS.Timeout | null = null;
  /** While non-zero, bind retries run every TAKEOVER_RETRY_MS until this time. */
  private fastBindUntil = 0;
  /** Why the last yield request failed; "" when none has. */
  private yieldFailure: YieldFailure | "" = "";
  /** The socket of a yield request in flight. */
  private yieldPeer: WebSocket | null = null;
  /** When this instance last released the port to another instance. */
  private yieldedAt = 0;
  /** Callbacks run whenever the connection or port state changes. */
  private readonly stateWaiters = new Set<() => void>();
  private closed = false;

  // Serialize all operations and cache the last full export until a write
  // invalidates it.
  private opChain: Promise<unknown> = Promise.resolve();
  private exportCache: { data: ExportedData; at: number } | null = null;
  /** The plans as first read after this server's last write, or as first
   * read at all. What differs from them was changed by someone else. Null
   * from a write until the next read. */
  private knownPlans: unknown[] | null = null;
  /** The executor instance `knownPlans` was read from. */
  private knownPlansFrom = "";

  constructor() {
    this.token = config.wsToken ?? this.loadOrCreateToken();
    this.listen();
  }

  /** Reads or creates `~/.projectionlab-mcp/ws-token`, keeping the folder
   * 0700 and the file 0600 even when they already existed with looser modes. */
  private loadOrCreateToken(): string {
    const dir = dirname(USER_ENV_FILE);
    const file = join(dir, "ws-token");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    restrictMode(dir, 0o700);
    try {
      const existing = readFileSync(file, "utf8").trim();
      if (existing) {
        restrictMode(file, 0o600);
        return existing;
      }
    } catch {
      // No token yet.
    }
    const token = randomBytes(24).toString("base64url");
    writeFileSync(file, token + "\n", { mode: 0o600 });
    restrictMode(file, 0o600);
    log.info("extension", `Generated WebSocket token at ${file}`);
    return token;
  }

  private notifyState(): void {
    for (const waiter of [...this.stateWaiters]) waiter();
  }

  private scheduleListen(delayMs: number): void {
    if (this.closed || this.retryTimer) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.listen();
    }, delayMs);
    this.retryTimer.unref();
  }

  /** Binds the WebSocket port. While another instance (another agent on
   * this machine) holds it, retries every PORT_RETRY_MS, so it takes over
   * once that instance exits; an operation arriving meanwhile asks the
   * holder to yield (requestPort). Executors reconnect on their own
   * schedule. */
  private listen(): void {
    if (this.closed || this.wss) return;
    const wss = new WebSocketServer({
      host: "127.0.0.1",
      port: config.wsPort,
    });
    this.wss = wss;
    wss.on("listening", () => {
      if (this.portBusy) {
        log.info("extension", `Port ${config.wsPort} is free; took over the listener`);
      }
      this.portBusy = false;
      this.fastBindUntil = 0;
      this.yieldFailure = "";
      // A yield request still out is moot once this instance holds the port.
      this.yieldPeer?.terminate();
      log.info("extension", `Listening on ws://127.0.0.1:${config.wsPort}`);
      this.notifyState();
    });
    wss.on("error", (err: NodeJS.ErrnoException) => {
      if (err.code === "EADDRINUSE") {
        if (!this.portBusy) {
          log.warn(
            "extension",
            `Port ${config.wsPort} is held by another process (usually another agent's ` +
              `projectionlab-mcp). Retrying every ${PORT_RETRY_MS / 1000}s; an operation arriving ` +
              "here asks the holder to hand the port over.",
          );
        }
        this.portBusy = true;
        if (this.wss === wss) this.wss = null;
        wss.close();
        const fast = this.fastBindUntil > Date.now();
        if (!fast && this.fastBindUntil !== 0) {
          this.fastBindUntil = 0;
          this.notifyState();
        }
        this.scheduleListen(fast ? TAKEOVER_RETRY_MS : PORT_RETRY_MS);
        return;
      }
      log.error("extension", `WebSocket server error: ${err.message}`);
    });
    wss.on("connection", (ws, req) => {
      // A socket emits "error" on a malformed frame (RFC 6455 5.1: client
      // frames must be masked), and an EventEmitter with no "error" listener
      // throws, which would end the process. Listen from the first moment, so
      // a peer that never authenticates cannot take the server down; an
      // adopted executor's errors are logged by adopt().
      ws.on("error", (err) => {
        if (this.conn !== ws) {
          log.warn("extension", `Socket error before authentication: ${err.message}`);
        }
      });
      const origin = req.headers.origin;
      const socket = req.socket;
      let preHelloBytes = 0;
      const countPreHelloBytes = (chunk: Buffer) => {
        preHelloBytes += chunk.length;
        if (preHelloBytes > MAX_PRE_HELLO_BYTES) {
          log.warn("extension", `Dropped connection from ${origin ?? "(no origin)"}: too much data before hello`);
          socket.off("data", countPreHelloBytes);
          socket.destroy();
        }
      };
      socket.on("data", countPreHelloBytes);
      if (!originAllowed(origin)) {
        log.warn("extension", `Rejected connection from origin ${origin}`);
        ws.close(CLOSE_CODES.AUTH_FAILED, "origin not allowed");
        return;
      }
      this.awaitHello(ws, wss, origin, () => socket.off("data", countPreHelloBytes));
    });
  }

  /** New sockets must send a valid hello (or, from another server instance,
   * a yield) before anything else. `accepted` lifts the pre-hello byte cap
   * and runs only when the socket becomes the executor or its yield is
   * honored; a refused socket stays capped while it closes. */
  private awaitHello(
    ws: WebSocket,
    wss: WebSocketServer,
    rawOrigin: string | undefined,
    accepted: () => void,
  ): void {
    const origin = rawOrigin ?? "(no origin)";
    const timer = setTimeout(() => {
      ws.close(CLOSE_CODES.AUTH_FAILED, "hello timeout");
    }, HELLO_TIMEOUT_MS);

    ws.once("message", (raw) => {
      clearTimeout(timer);
      const hello = parseFrame(raw);
      if (!hello) {
        ws.close(CLOSE_CODES.AUTH_FAILED, "malformed hello");
        return;
      }
      if (hello.type === "yield") {
        // Only another server process sends a yield; a browser always sends
        // an Origin header, so a socket carrying one is refused outright.
        if (rawOrigin !== undefined || hello.token !== this.token) {
          log.warn("extension", `Refused a yield request from ${origin}`);
          ws.close(CLOSE_CODES.AUTH_FAILED, "yield refused");
          return;
        }
        accepted();
        this.yieldPort(ws);
        return;
      }
      if (hello.type !== "hello" || hello.token !== this.token) {
        log.warn("extension", `Auth failed for connection from ${origin}`);
        ws.close(CLOSE_CODES.AUTH_FAILED, "bad token");
        return;
      }
      if (hello.protocolVersion !== PROTOCOL_VERSION) {
        log.warn(
          "extension",
          `Protocol mismatch: executor ${hello.executor} speaks v${hello.protocolVersion}, server v${PROTOCOL_VERSION}`,
        );
        ws.close(CLOSE_CODES.VERSION_MISMATCH, "protocol version mismatch");
        return;
      }
      // A socket accepted before this instance released the port must not
      // become its executor: the browser belongs to the new holder. The
      // ordinary close sends the executor there.
      if (this.wss !== wss) {
        ws.close(CLOSE_CODES.HANDED_OVER, "port handed over");
        return;
      }
      // Only authenticated hellos reach the connection decision, so an
      // unauthenticated client can neither displace an executor nor learn
      // that one is connected.
      const instanceId =
        typeof hello.instanceId === "string" &&
        hello.instanceId.length >= 1 &&
        hello.instanceId.length <= 64
          ? hello.instanceId
          : "";
      const hasFeature = (name: HelloFeature) =>
        Array.isArray(hello.features) && hello.features.includes(name);
      const editAccess: EditAccess =
        typeof hello.allowEdits === "boolean"
          ? hello.allowEdits
            ? "enabled"
            : "disabled"
          : "unsupported";
      this.admit(ws, hello.executor, instanceId, hello.takeover === true, accepted, {
        guardsApiVersion: hasFeature("expectApiVersion"),
        appResults: hasFeature("appResults"),
        storeReads: hasFeature("storeReads"),
        selectPlan: hasFeature("selectPlan"),
        editAccess,
      });
    });
  }

  /**
   * Decide whether an authenticated hello becomes the active executor. The
   * incumbent keeps the connection: a newcomer is refused with BUSY unless it
   * requests takeover, or repeats the incumbent's instance id (an executor
   * must never be locked out by its own stale socket). An incumbent whose
   * socket is not open is dead and gets dropped first; the heartbeat is what
   * clears a crashed incumbent that still looks open. `accepted` runs only
   * for a socket that is adopted.
   */
  private admit(
    ws: WebSocket,
    executor: string,
    instanceId: string,
    takeover: boolean,
    accepted: () => void,
    caps: ExecutorCapabilities,
  ): void {
    const incumbent = this.conn;
    if (!incumbent || incumbent.readyState !== WebSocket.OPEN) {
      if (incumbent) this.dropConnection("dropping a dead executor connection");
      accepted();
      this.adopt(ws, executor, instanceId, caps);
      return;
    }
    if (takeover || (instanceId !== "" && instanceId === this.connInstanceId)) {
      accepted();
      this.adopt(ws, executor, instanceId, caps);
      return;
    }
    log.info(
      "extension",
      `Refusing ${executor} with BUSY: ${this.connExecutor} holds the connection`,
    );
    ws.close(CLOSE_CODES.BUSY, "another executor holds the connection");
  }

  /** Promote an authenticated socket to the active connection. Replacing a
   * live incumbent (takeover or same instance id) closes it with 4003. */
  private adopt(
    ws: WebSocket,
    executor: string,
    instanceId: string,
    caps: ExecutorCapabilities,
  ): void {
    if (this.conn && this.conn !== ws) {
      log.info("extension", `Replacing ${this.connExecutor} with ${executor}`);
      this.conn.close(CLOSE_CODES.REPLACED, "replaced by newer connection");
      // The replaced executor's state must not leak into the new one: its
      // cached export could be served from the previous browser, its
      // unanswered requests would hang until the 60s timeout, and a pong the
      // old executor never sent must not drop the new one at the next
      // heartbeat tick. The new socket and the heartbeat stay as they are.
      this.exportCache = null;
      this.awaitingPong = false;
      this.abandonRequests("executor was replaced");
    }
    this.conn = ws;
    this.connExecutor = executor;
    this.connInstanceId = instanceId;
    this.connGuardsApiVersion = caps.guardsApiVersion;
    this.connAppResults = caps.appResults;
    this.connStoreReads = caps.storeReads;
    this.connSelectPlan = caps.selectPlan;
    this.connEditAccess = caps.editAccess;
    log.info("extension", `Executor connected: ${executor} (plan edits ${caps.editAccess})`);
    ws.send(
      JSON.stringify({
        type: "helloAck",
        protocolVersion: PROTOCOL_VERSION,
        serverVersion: VERSION,
        minExtensionVersion: MIN_EXTENSION_VERSION,
      }),
    );

    ws.on("message", (raw) => this.onFrame(ws, raw));
    ws.on("close", () => {
      if (this.conn === ws) {
        log.warn("extension", `Executor disconnected: ${this.connExecutor}`);
        this.dropConnection("executor disconnected");
      }
    });
    ws.on("error", (err) => {
      log.warn("extension", `Socket error from ${executor}: ${err.message}`);
    });
    this.startHeartbeat();
    this.notifyState();
  }

  /**
   * Hand the port to the server instance that sent a yield frame on `peer`.
   * Runs on the operation chain, so an operation already sent to the
   * browser finishes before the executor is dropped. The executor is closed
   * with HANDED_OVER, an ordinary code, so it reconnects within seconds and
   * reaches the new holder. This instance then waits for the port like any
   * other, and asks for it back when its next operation arrives.
   */
  private yieldPort(peer: WebSocket): void {
    log.info("extension", "Another projectionlab-mcp instance asked for the port");
    void this.serialize(async () => {
      const wss = this.wss;
      if (this.closed || !wss || peer.readyState !== WebSocket.OPEN) {
        // This instance no longer holds the port (it yielded to someone
        // else meanwhile, or is shutting down), so the port is released as
        // far as this peer is concerned.
        peer.close(CLOSE_CODES.YIELDED, "port released");
        return;
      }
      this.wss = null;
      wss.close();
      this.dropConnection(
        "handed the connection to another projectionlab-mcp instance",
        CLOSE_CODES.HANDED_OVER,
      );
      this.portBusy = true;
      this.yieldedAt = Date.now();
      peer.close(CLOSE_CODES.YIELDED, "port released");
      log.info("extension", `Released port ${config.wsPort} to another projectionlab-mcp instance`);
      this.scheduleListen(PORT_RETRY_MS);
      this.notifyState();
    });
  }

  /**
   * Ask the instance holding the port to yield it. Resolves "yielded" when
   * it closes the socket with YIELDED, and "free" when nothing accepts the
   * connection or the holder drops it (it just exited). Otherwise resolves
   * the failure: "refused" when the holder answers 4001 (a server that
   * predates yield frames, or one with a different token), "slow" when a
   * holder that accepted the socket does not release the port within
   * YIELD_TIMEOUT_MS, and "foreign" when the holder does not complete a
   * WebSocket upgrade (a process that is not projectionlab-mcp).
   */
  private requestPort(): Promise<"yielded" | "free" | YieldFailure> {
    return new Promise((resolve) => {
      const peer = new WebSocket(`ws://127.0.0.1:${config.wsPort}`);
      this.yieldPeer = peer;
      let failure: YieldFailure | "" = "";
      const giveUp = (why: YieldFailure) => {
        failure = why;
        peer.terminate();
      };
      const handshakeTimer = setTimeout(() => giveUp("foreign"), YIELD_HANDSHAKE_MS);
      const timer = setTimeout(() => giveUp("slow"), YIELD_TIMEOUT_MS);
      handshakeTimer.unref();
      timer.unref();
      peer.on("open", () => {
        clearTimeout(handshakeTimer);
        peer.send(JSON.stringify({ type: "yield", token: this.token }));
      });
      peer.on("unexpected-response", () => giveUp("foreign"));
      peer.on("error", (err) => {
        log.debug("extension", `Yield request socket error: ${err.message}`);
      });
      peer.on("close", (code) => {
        clearTimeout(handshakeTimer);
        clearTimeout(timer);
        if (this.yieldPeer === peer) this.yieldPeer = null;
        if (code === CLOSE_CODES.YIELDED) resolve("yielded");
        else if (code === CLOSE_CODES.AUTH_FAILED) resolve("refused");
        else resolve(failure || "free");
      });
    });
  }

  /** Resolves once `done()` holds, rechecked on every state change, or
   * after `timeoutMs`. */
  private waitForState(done: () => boolean, timeoutMs: number): Promise<void> {
    return new Promise((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        this.stateWaiters.delete(check);
        resolve();
      };
      const check = () => {
        if (done()) finish();
      };
      const timer = setTimeout(finish, timeoutMs);
      this.stateWaiters.add(check);
      check();
    });
  }

  /**
   * The connected executor's socket. While another instance holds the port,
   * asks it to yield, binds the port, and waits for the executor to
   * reconnect here. When another waiting instance wins the bind instead, the
   * next round asks that instance. Runs on the operation chain, so
   * concurrent operations send one yield between them.
   */
  private async executorSocket(): Promise<WebSocket> {
    for (
      let round = 0;
      round < TAKEOVER_ROUNDS && !this.conn && this.portBusy && !this.closed;
      round++
    ) {
      // Right after yielding, the new holder may not have bound the port
      // yet; asking now would find it free and race that instance for it.
      // Waiting out its bind window means the request reaches the new
      // holder and becomes an ordinary yield.
      const sinceYield = Date.now() - this.yieldedAt;
      if (sinceYield < TAKEOVER_BIND_MS) {
        await new Promise((r) => setTimeout(r, TAKEOVER_BIND_MS - sinceYield));
      }
      // The bind retry may have taken the port during that wait; a yield
      // sent then would reach this instance's own listener.
      if (this.portBusy && !this.closed) {
        const outcome = await this.requestPort();
        if (outcome !== "yielded" && outcome !== "free") {
          this.yieldFailure = outcome;
          break;
        }
        if (this.portBusy && !this.closed) {
          log.info("extension", `Taking over port ${config.wsPort}`);
          this.yieldFailure = "";
          this.fastBindUntil = Date.now() + TAKEOVER_BIND_MS;
          if (this.retryTimer) {
            clearTimeout(this.retryTimer);
            this.retryTimer = null;
          }
          // An attempt in flight retries on the fast schedule from its error
          // handler; otherwise start one now.
          this.listen();
        }
      }
      await this.waitForState(
        () => this.conn !== null || this.closed || (this.portBusy && this.fastBindUntil === 0),
        EXECUTOR_WAIT_MS,
      );
    }
    if (!this.conn) {
      throw new ProjectionLabError(
        "EXTENSION_NOT_CONNECTED",
        "No browser-side executor is connected",
        this.notConnectedReason(),
      );
    }
    return this.conn;
  }

  private onFrame(ws: WebSocket, raw: unknown): void {
    if (this.conn !== ws) return;
    const frame = parseFrame(raw);
    if (!frame) {
      log.warn("extension", "Dropping malformed frame");
      return;
    }
    if (frame.type === "pong") {
      this.awaitingPong = false;
      return;
    }
    if (frame.type === "response") {
      this.settle(frame);
      return;
    }
    if (frame.type === "settings" && typeof frame.allowEdits === "boolean") {
      const access: EditAccess = frame.allowEdits ? "enabled" : "disabled";
      if (access !== this.connEditAccess) {
        log.info("extension", `Plan edits ${access} by ${this.connExecutor}`);
      }
      this.connEditAccess = access;
    }
  }

  private settle(frame: ResponseFrame): void {
    const pending = this.pending.get(frame.id);
    if (!pending) return;
    this.pending.delete(frame.id);
    clearTimeout(pending.timer);
    if (frame.ok) {
      pending.resolve(frame.result);
    } else {
      const code = frame.error?.code ?? "UNKNOWN";
      const message = frame.error?.message ?? "executor reported an error";
      pending.reject(this.wireError(code, message));
    }
  }

  private wireError(code: WireErrorCode, message: string): ProjectionLabError {
    switch (code) {
      case "NO_TAB":
        return new ProjectionLabError(
          "PAGE_NOT_LOADED",
          `No ProjectionLab tab: ${message}`,
          "Open https://app.projectionlab.com in the browser running the bridge extension. " +
            "On ProjectionLab Early Access, open https://ea.projectionlab.com and press " +
            "Allow ea.projectionlab.com on the extension's options page.",
        );
      case "API_NOT_AVAILABLE":
        return new ProjectionLabError(
          "API_NOT_AVAILABLE",
          message,
          "Make sure you are logged in to ProjectionLab and plugins are enabled in Account Settings",
        );
      case "API_KEY_INVALID":
        return new ProjectionLabError(
          "API_KEY_INVALID",
          message,
          "Check that PL_API_KEY matches your key in Account Settings > Plugins",
        );
      case "TIMEOUT":
        return new ProjectionLabError(
          "TIMEOUT",
          message,
          "The ProjectionLab page did not respond in time - check the tab and try again",
        );
      case "CONTRACT_CHANGED":
        return contractChangedError(message);
      case "APP_BUSY":
        return new ProjectionLabError(
          "APP_BUSY",
          message,
          "Ask the user to finish or close what is open in ProjectionLab (a dialog, Compare or What If), then try again.",
        );
      case "APP_RESULTS_UNAVAILABLE":
        return new ProjectionLabError(
          "APP_RESULTS_UNAVAILABLE",
          message,
          "This ProjectionLab release stores its results differently from the one this server knows. " +
            "Ask the user to look at the result in ProjectionLab; an update to projectionlab-mcp may read it.",
        );
      case "RUN_IN_PROGRESS":
        return new ProjectionLabError(
          "RUN_IN_PROGRESS",
          message,
          "Wait for the run to finish, then read it with projectionlab_get_chance_of_success.",
        );
      case "RUN_UNAVAILABLE":
        return new ProjectionLabError(
          "RUN_UNAVAILABLE",
          message,
          "Ask the user to check the ProjectionLab screen: it may still be loading, or the plan may need attention before it runs.",
        );
      case "EDITS_DISABLED":
        // The browser refused the write; the switch was turned off before
        // the settings frame saying so arrived.
        this.connEditAccess = "disabled";
        return editsDisabledError("disabled");
      case "INVALID_INPUT":
        return new ProjectionLabError(
          "INVALID_INPUT",
          message,
          "Verify the input against a fresh export with projectionlab_export_data and try again.",
        );
      default:
        return new ProjectionLabError(
          "UNKNOWN",
          message,
          "The Plugin API rejected the operation. Verify the payload shape against a fresh export and try again.",
        );
    }
  }

  private startHeartbeat(): void {
    if (this.heartbeat) return;
    this.awaitingPong = false;
    this.heartbeat = setInterval(() => {
      if (!this.conn) return;
      if (this.awaitingPong) {
        log.warn("extension", "Heartbeat missed; dropping executor");
        this.conn.terminate();
        this.dropConnection("heartbeat missed");
        return;
      }
      this.awaitingPong = true;
      this.conn.send(JSON.stringify({ type: "ping" }));
    }, HEARTBEAT_INTERVAL_MS);
  }

  /** Reject every in-flight request; the executor that was sent to is gone. */
  private abandonRequests(reason: string): void {
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(
        new ProjectionLabError(
          "EXTENSION_NOT_CONNECTED",
          `Request ${id} aborted: ${reason}`,
          "The browser-side executor disconnected mid-request. Check the browser and retry.",
        ),
      );
    }
    this.pending.clear();
  }

  /** Forget the executor. With `closeCode`, the socket gets a close frame
   * carrying that code; otherwise it is terminated. */
  private dropConnection(reason: string, closeCode?: number): void {
    // Close the socket if it's still live - wss.close() waits for all
    // clients, so leaving it open would hang shutdown.
    try {
      if (closeCode === undefined) this.conn?.terminate();
      else this.conn?.close(closeCode, reason);
    } catch {
      // Already gone.
    }
    this.conn = null;
    this.connExecutor = "";
    this.connInstanceId = "";
    this.connGuardsApiVersion = false;
    this.connAppResults = false;
    this.connStoreReads = false;
    this.connSelectPlan = false;
    this.connEditAccess = "unsupported";
    this.awaitingPong = false;
    this.exportCache = null;
    if (this.heartbeat) {
      clearInterval(this.heartbeat);
      this.heartbeat = null;
    }
    this.abandonRequests(reason);
    this.notifyState();
  }

  private serialize<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.opChain.then(fn, fn);
    this.opChain = next.catch(() => {});
    return next;
  }

  /** Why no executor can be reached, with the fix, for error messages. */
  private notConnectedReason(): string {
    if (this.portBusy && this.yieldFailure === "refused") {
      return (
        `Port ${config.wsPort} is held by another process that did not hand it over. Usually that ` +
        "is an older projectionlab-mcp started by another agent or session on this machine (older " +
        "versions cannot hand the port over), or one started with a different PL_WS_TOKEN. Close " +
        "that session or quit its MCP host (or update its projectionlab-mcp); this server takes " +
        "over within seconds of the port coming free."
      );
    }
    if (this.portBusy && this.yieldFailure === "slow") {
      return (
        `Port ${config.wsPort} is held by another projectionlab-mcp instance that is still busy ` +
        "with its own operations and did not release the port in time. Try again shortly."
      );
    }
    if (this.portBusy && this.yieldFailure === "foreign") {
      return (
        `Port ${config.wsPort} is held by a program that is not projectionlab-mcp. Stop that ` +
        "program, or set PL_WS_PORT to a free port for this server and enter the same port on " +
        "the extension's options page."
      );
    }
    if (this.portBusy) {
      return (
        `Port ${config.wsPort} is held by another projectionlab-mcp instance, and handing it over ` +
        "to this one did not complete. Try again; if it keeps failing, close the other agent's " +
        "session or quit its MCP host."
      );
    }
    return `No browser-side executor is connected to ws://127.0.0.1:${config.wsPort}. ${EXTENSION_HELP}`;
  }

  private requireApiKey(): string {
    if (!config.apiKey) {
      throw new ProjectionLabError(
        "API_KEY_MISSING",
        "PL_API_KEY is not set",
        "Copy the Plugin API Key from ProjectionLab Account Settings > Plugins and set PL_API_KEY " +
          `in this MCP server's env block or in ${USER_ENV_FILE}, then restart the MCP host`,
      );
    }
    return config.apiKey;
  }

  /**
   * Send one request to the executor. Call only from the operation chain.
   *
   * A write passes the guard from assertWriteSupported, and is sent only on
   * the socket the guard's version was read from: a write that would reach
   * another executor is refused, since that executor could be on another
   * ProjectionLab version, and a plan write's conflict check was read from
   * the first one. An executor that honors expectApiVersion also checks the
   * page's version in the same page turn as the call.
   */
  private async request(
    method: WireMethod,
    params: unknown[],
    timeoutMs = REQUEST_TIMEOUT_MS,
    guard?: WriteGuard,
  ): Promise<unknown> {
    const conn = await this.executorSocket();
    // Every write passes here, inside the operation chain, so no tool can
    // send one to an executor whose edits are not enabled.
    if (!READ_METHODS.includes(method) && this.connEditAccess !== "enabled") {
      throw editsDisabledError(this.connEditAccess);
    }
    const id = `${this.idPrefix}-${this.nextId++}`;
    const frame: RequestFrame = { type: "request", id, method, params };
    if (guard) {
      if (conn !== guard.socket) {
        throw contractChangedError(
          "The browser executor changed after the Plugin API version was checked",
        );
      }
      if (this.connGuardsApiVersion) frame.expectApiVersion = guard.apiVersion;
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(
          new ProjectionLabError(
            "TIMEOUT",
            `${method} timed out after ${timeoutMs}ms`,
            "The browser did not respond - check that the ProjectionLab tab is open and responsive",
          ),
        );
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      conn.send(JSON.stringify(frame));
    });
  }

  /** Tier 0: console snippet that turns a PL tab into the executor. */
  bootstrapSnippet(): string {
    return buildBootstrapSnippet(config.wsPort, this.token);
  }

  invalidateCache(): void {
    this.exportCache = null;
  }

  async checkConnection(): Promise<ConnectionStatus> {
    const result: ConnectionStatus = {
      browser: false,
      pageLoaded: false,
      apiAvailable: false,
      apiKeyValid: false,
      errors: [],
      writesEnabled: false,
    };
    return this.serialize(async () => {
      if (!config.apiKey) {
        try {
          this.requireApiKey();
        } catch (err) {
          const e = err as ProjectionLabError;
          result.errors.push(statusLine(e));
        }
      }
      try {
        await this.executorSocket();
      } catch {
        result.errors.push(`EXTENSION_NOT_CONNECTED: ${this.notConnectedReason()}`);
        return result;
      }
      result.browser = true;
      result.executor = this.connExecutor || undefined;
      result.writesEnabled = this.connEditAccess === "enabled";
      try {
        await this.request(
          "waitForApi",
          [config.apiReadyTimeoutMs],
          config.apiReadyTimeoutMs + 5_000,
        );
        result.pageLoaded = true;
        result.apiAvailable = true;
      } catch (err) {
        if (err instanceof ProjectionLabError && err.code === "API_NOT_AVAILABLE") {
          result.pageLoaded = true;
        }
        result.errors.push(
          err instanceof ProjectionLabError
            ? statusLine(err)
            : String(err),
        );
        return result;
      }
      try {
        result.apiContract = await this.fetchContract();
      } catch (err) {
        result.errors.push(err instanceof ProjectionLabError ? statusLine(err) : String(err));
      }
      if (!config.apiKey) return result;
      try {
        await this.request("validateApiKey", [{ key: config.apiKey }]);
        result.apiKeyValid = true;
      } catch {
        result.errors.push(
          "API key rejected. Check PL_API_KEY matches your Plugin API Key in Account Settings.",
        );
      }
      return result;
    });
  }

  async apiContract(): Promise<ApiContract> {
    return this.serialize(() => this.fetchContract());
  }

  /**
   * The Plugin API contract the connected page offers, read fresh on every
   * call so a page reloaded onto another ProjectionLab version is never
   * written to under the old contract. Call only from the operation chain.
   *
   * An executor that predates the apiVersion meta-operation rejects it; the
   * API's member list then decides. A page whose API has no `version` member
   * is ProjectionLab 4 and is refused, and so is one whose `version` is not
   * contract 2.
   */
  private async fetchContract(): Promise<ApiContract> {
    return (await this.readContract()).contract;
  }

  /** fetchContract, with the raw version and the socket it was read on. */
  private async readContract(): Promise<{
    contract: ApiContract;
    apiVersion: unknown;
    socket: WebSocket;
  }> {
    const socket = await this.executorSocket();
    let version: unknown;
    try {
      version = (await this.request("apiVersion", [])) ?? null;
    } catch (err) {
      if (!(err instanceof ProjectionLabError) || err.code !== "UNKNOWN") throw err;
      const members = (await this.request("describeApi", [])) as Record<string, string>;
      if (members && typeof members === "object" && "version" in members) {
        throw new ProjectionLabError(
          "EXECUTOR_OUTDATED",
          "The ProjectionLab page reports a Plugin API version that this browser executor cannot read",
          "Update the MCP Bridge for ProjectionLab extension, or paste a fresh snippet from projectionlab_get_bootstrap. Nothing was written.",
        );
      }
      throw projectionLab4Error();
    }
    return { contract: contractFromVersion(version), apiVersion: version, socket };
  }

  /**
   * Refuses a write the page does not support, and returns the guard to
   * pass to the write's request. Call only from the operation chain, in the
   * same entry as the write it guards.
   */
  private async assertWriteSupported(method: WireMethod): Promise<WriteGuard> {
    const { apiVersion, socket } = await this.readContract();
    if (!writeSupported(method)) throw writeNotSupportedError(method);
    return { apiVersion, socket };
  }

  /** Refuses an executor that cannot serve the requested app method. Call only
   * from the operation chain, after executorSocket. */
  private requireAppResults(method: AppMethod): void {
    const isAction = method === "openScreen" || method === "startMonteCarlo";
    if (this.connAppResults || (isAction && this.connStoreReads)) return;
    throw this.outdatedExecutorError("cannot read ProjectionLab's results");
  }

  private outdatedExecutorError(what: string): ProjectionLabError {
    return new ProjectionLabError(
      "EXECUTOR_OUTDATED",
      `The connected browser executor (${this.connExecutor || "unknown"}) ${what}`,
      "Ask the user to update the MCP Bridge for ProjectionLab extension (their browser's extensions page, or the store it came from), " +
        "or paste a fresh snippet from projectionlab_get_bootstrap. Everything else keeps working meanwhile.",
    );
  }

  private outdatedStoreReadsError(): ProjectionLabError {
    return this.outdatedExecutorError("cannot read ProjectionLab's stores");
  }

  supportsStoreReads(): boolean {
    return this.connStoreReads;
  }

  supportsSelectPlan(): boolean {
    return this.connSelectPlan;
  }

  async selectPlan(planId: string): Promise<SelectPlanResult> {
    if (typeof planId !== "string" || planId.length === 0) {
      throw new ProjectionLabError(
        "INVALID_INPUT",
        "selectPlan requires a non-empty plan id",
        "Pass a plan ID from projectionlab_get_summary and retry.",
      );
    }
    return this.serialize(async () => {
      await this.executorSocket();
      if (!this.connSelectPlan) {
        throw this.outdatedExecutorError("cannot switch plans");
      }
      let raw: unknown;
      try {
        raw = await this.request("selectPlan", [{ key: this.requireApiKey(), planId }]);
      } finally {
        // The in-page switch may have landed even if the post-switch check threw.
        this.invalidateCache();
      }
      const parsed = parseSelectPlanResult(redactSecrets(raw, { byName: true }));
      if (!parsed) {
        throw new ProjectionLabError(
          "APP_RESULTS_UNAVAILABLE",
          "The browser executor returned an unexpected result for selectPlan",
          "Retry; if it keeps happening, ask the user to update the MCP Bridge for ProjectionLab extension or paste a fresh snippet from projectionlab_get_bootstrap.",
        );
      }
      return parsed;
    });
  }

  async appRequest(method: AppMethod, options: Record<string, unknown> = {}): Promise<unknown> {
    return this.serialize(async () => {
      try {
        await this.executorSocket();
        this.requireAppResults(method);
        return await this.request(method, [{ ...options, key: this.requireApiKey() }]);
      } finally {
        if (method === "startMonteCarlo") this.invalidateCache();
      }
    });
  }

  private async callReadStores(select: StoreSelection[], key: string): Promise<ReadStoresResult> {
    const raw = await this.request("readStores", [{ key, select }]);
    return redactSecrets(raw, { byName: true }) as ReadStoresResult;
  }

  async readStores(select: StoreSelection[]): Promise<ReadStoresResult> {
    return this.serialize(async () => {
      await this.executorSocket();
      if (!this.connStoreReads) throw this.outdatedStoreReadsError();
      return this.callReadStores(select, this.requireApiKey());
    });
  }

  async appBusy(): Promise<AppBusy | null> {
    return this.serialize(() => this.readAppBusy());
  }

  /**
   * Compare and What If, and the revisions a write's result carries, read
   * from the page. Call only from the operation chain. Answers null when
   * the executor cannot read the app's stores or the stores are not
   * readable: writes then go ahead as they do without these tools.
   */
  private async readAppBusy(): Promise<AppBusy | null> {
    await this.executorSocket();
    const apiKey = config.apiKey;
    return readAppBusyState({
      hasStoreReads: this.connStoreReads && Boolean(apiKey),
      hasAppResults: this.connAppResults && Boolean(apiKey),
      callReadStores: (select) => this.callReadStores(select, apiKey ?? ""),
      callAppState: () => this.request("appState", [{ key: apiKey }]),
    });
  }

  /**
   * Refuses a write while Compare or What If is on, and returns the
   * revisions to report with it. Call only from the operation chain, in
   * the same entry as the write, just before it.
   */
  private async writeContext(): Promise<WriteContext> {
    // A write `request` would refuse reads nothing from the page first.
    if (this.connEditAccess !== "enabled") throw editsDisabledError(this.connEditAccess);
    const busy = await this.readAppBusy();
    if (!busy) return {};
    if (busy.comparing || busy.whatIf) throw appBusyWriteError(busy.whatIf);
    return busy.context;
  }

  async editAccess(): Promise<EditAccess> {
    return this.serialize(async () => {
      await this.executorSocket();
      return this.connEditAccess;
    });
  }

  async describePluginApi(): Promise<Record<string, string>> {
    return this.serialize(async () => {
      return (await this.request("describeApi", [])) as Record<string, string>;
    });
  }

  async exportData(opts?: { fresh?: boolean }): Promise<ExportedData> {
    const cached = (): ExportedData | undefined => {
      if (
        !opts?.fresh &&
        this.exportCache &&
        Date.now() - this.exportCache.at < config.exportCacheMs
      ) {
        log.debug("extension", "exportData served from cache");
        return this.exportCache.data;
      }
      return undefined;
    };
    const hit = cached();
    if (hit) return hit;
    return this.serialize(async () => {
      // A read queued behind another export reuses the result it just cached.
      const queuedHit = cached();
      if (queuedHit) return queuedHit;
      log.info("extension", "Calling exportData");
      const start = Date.now();
      const data = (await this.request("exportData", [
        { key: this.requireApiKey() },
      ])) as ExportedData;
      log.info("extension", `exportData completed in ${Date.now() - start}ms`);
      this.exportCache = { data, at: Date.now() };
      if (this.knownPlans === null) {
        this.knownPlans = plansOf(data);
        this.knownPlansFrom = this.connInstanceId;
      }
      return data;
    });
  }

  /** Compares `current` with the known plans and forgets them, because the
   * write that follows changes what this server knows. */
  private takeOutsideChanges(current: unknown[]): Pick<WriteContext, "outsideChanges"> {
    const known = this.knownPlansFrom === this.connInstanceId ? this.knownPlans : null;
    this.knownPlans = null;
    const outside = known ? outsideChanges(known, current) : undefined;
    return outside ? { outsideChanges: outside } : {};
  }

  /** `takeOutsideChanges` for a write that does not read the plans itself.
   * ProjectionLab copies account changes into plans, so the comparison has to
   * happen first. A read that fails reports nothing and lets the write go on. */
  private async readOutsideChanges(): Promise<Pick<WriteContext, "outsideChanges">> {
    if (this.knownPlans === null) return {};
    try {
      const data = (await this.request("exportData", [{ key: this.requireApiKey() }])) as ExportedData;
      return this.takeOutsideChanges(exportSections(data).plans);
    } catch (err) {
      log.warn("extension", `Could not compare the plans before a write: ${err}`);
      this.knownPlans = null;
      return {};
    }
  }

  async updateAccount(
    accountId: string,
    data: Record<string, unknown>,
    force: boolean | undefined,
  ): Promise<WriteContext> {
    return this.serialize(async () => {
      try {
        log.info(
          "extension",
          `Calling updateAccount for ${accountId}${force ? " (force)" : ""}`,
        );
        const opts: { key: string; force?: string } = { key: this.requireApiKey() };
        if (force) opts.force = "true";
        const guard = await this.assertWriteSupported("updateAccount");
        const context = await this.writeContext();
        const outside = await this.readOutsideChanges();
        await this.request("updateAccount", [accountId, data, opts], REQUEST_TIMEOUT_MS, guard);
        return { ...context, ...outside };
      } finally {
        this.invalidateCache();
      }
    });
  }

  private async restoreCall(method: WireMethod, payload: unknown): Promise<WriteContext> {
    return this.serialize(async () => {
      try {
        const key = this.requireApiKey();
        const guard = await this.assertWriteSupported(method);
        const context = await this.writeContext();
        log.info("extension", `Calling ${method}`);
        const outside = await this.readOutsideChanges();
        await this.request(method, [payload, { key }], REQUEST_TIMEOUT_MS, guard);
        return { ...context, ...outside };
      } finally {
        this.invalidateCache();
      }
    });
  }

  async restoreCurrentFinances(state: unknown): Promise<WriteContext> {
    return this.restoreCall("restoreCurrentFinances", state);
  }

  async restorePlans(plans: unknown[]): Promise<WriteContext> {
    return this.restoreCall("restorePlans", plans);
  }

  /** Re-reads the plans and writes `plans` as one entry on the operation
   * chain, so neither a hand-over to another instance nor another operation
   * of this one can run between the conflict check and the write. */
  async restorePlansIfUnchanged(read: unknown[], plans: unknown[]): Promise<WriteContext> {
    return this.serialize(async () => {
      try {
        const key = this.requireApiKey();
        const guard = await this.assertWriteSupported("restorePlans");
        const data = await this.request("exportData", [{ key }]);
        const current = exportSections(data).plans;
        const changes = planChanges(read, current);
        if (changes.length > 0) throw planConflictError(changes);
        const context = await this.writeContext();
        const outside = this.takeOutsideChanges(current);
        log.info("extension", "Calling restorePlans");
        await this.request("restorePlans", [plans, { key }], REQUEST_TIMEOUT_MS, guard);
        return { ...context, ...outside };
      } finally {
        this.invalidateCache();
      }
    });
  }

  async restoreSettings(settings: unknown): Promise<WriteContext> {
    return this.restoreCall("restoreSettings", settings);
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    this.notifyState();
    this.yieldPeer?.terminate();
    this.dropConnection("server shutting down");
    if (this.wss) {
      log.info("extension", "Closing WebSocket server");
      await new Promise<void>((resolve) => this.wss?.close(() => resolve()));
      this.wss = null;
    }
  }
}
