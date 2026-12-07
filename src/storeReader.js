/**
 * Reads data-addressed slices of ProjectionLab's Pinia stores inside a bundled
 * allowlist, and performs the two fixed UI actions (openScreen, startMonteCarlo).
 *
 * This one function is the page code embedded by the bootstrap snippet and
 * injected by the extension (`scripting.executeScript`). Both copy only the
 * function, not its module, so everything it uses is declared inside it.
 *
 * @param {{ method: string, params?: unknown[] }} request
 * @returns {Promise<{ ok: true, result: unknown } | { ok: false, error: { code: string, message: string } }>}
 */
export async function storeReaderRequest(request) {
  const MAX_DEPTH = 12;
  const MAX_NODES = 200_000;
  const MAX_BYTES = 4 * 1024 * 1024;
  // Mirrors SECRET_KEY_PATTERN in src/redact.ts; kept in sync by test/wire-lists.test.mjs.
  const SECRET_KEY_PATTERN =
    /^(.*[-_])?(api[-_]?key|plugin[-_]?api[-_]?key|token|auth[-_]?token|authorization|password|passwd|secret|client[-_]?secret)([-_].*)?$/i;
  const DISALLOWED_SEGMENTS = new Set(["__proto__", "prototype", "constructor"]);
  const ALLOWED_ROOTS = {
    plan: new Set(["plan", "simulationRun", "simulationRunRevision"]),
    "monte-carlo": new Set(["montecarlo"]),
    worker: new Set(["monteCarloState"]),
    compare: new Set(["compare", "isComparing", "isWhatIf"]),
  };

  const fail = (code, message) => Object.assign(new Error(message), { code });
  const unavailable = (what) =>
    fail("APP_RESULTS_UNAVAILABLE", `Projection results are not readable in this ProjectionLab version (${what}).`);
  const isNumber = (value) => typeof value === "number" && Number.isFinite(value);
  const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
  const planSummary = (obj) =>
    isObject(obj) && typeof obj.id === "string"
      ? { id: obj.id, name: typeof obj.name === "string" ? obj.name : "" }
      : { id: "", name: "" };

  function waitForApi(timeoutMs) {
    return new Promise((resolve, reject) => {
      const deadline = Date.now() + timeoutMs;
      const poll = () => {
        if (globalThis.projectionlabPluginAPI) return resolve(globalThis.projectionlabPluginAPI);
        if (Date.now() >= deadline) {
          return reject(
            fail(
              "API_NOT_AVAILABLE",
              `ProjectionLab Plugin API did not appear within ${Math.round(timeoutMs / 1000)} seconds`,
            ),
          );
        }
        setTimeout(poll, 500);
      };
      poll();
    });
  }

  function classifyError(error) {
    const known = ["API_NOT_AVAILABLE", "APP_BUSY", "APP_RESULTS_UNAVAILABLE", "INVALID_INPUT", "RUN_IN_PROGRESS", "RUN_UNAVAILABLE"];
    if (known.includes(error?.code)) return error.code;
    const message = error instanceof Error ? error.message : String(error);
    return /api.?key|invalid key|unauthori[sz]ed|forbidden|\b401\b|\b403\b/i.test(message) ? "API_KEY_INVALID" : "UNKNOWN";
  }

  function app() {
    const vueApp = globalThis.document?.querySelector("#app")?.__vue_app__;
    const globals = vueApp?.config?.globalProperties;
    const stores = globals?.$pinia?._s;
    const router = globals?.$router;
    if (!stores || typeof stores.get !== "function") throw unavailable("no Pinia stores");
    if (!router || typeof router.push !== "function") throw unavailable("no router");
    return { stores, router };
  }

  function routeString(router) {
    const path = router.currentRoute?.value?.path;
    return typeof path === "string" ? path : null;
  }

  function requireRoutePath(router) {
    const path = routeString(router);
    if (path === null) throw unavailable("no current route");
    return path;
  }

  const isChanceOfSuccessScreen = (path) => path === "/chance-of-success" || path.startsWith("/chance-of-success/");
  // Routes mirror APP_SCREENS in src/appMap.ts; checked in test/wire-lists.test.mjs.
  const SCREENS = {
    plan: {
      route: "/plan/overview",
      isOpen: (path) => path === "/plan" || (path.startsWith("/plan/") && !path.startsWith("/plan/settings")),
    },
    chanceOfSuccess: {
      route: "/chance-of-success",
      isOpen: isChanceOfSuccessScreen,
    },
    home: {
      route: "/home",
      isOpen: (path) => path === "/" || path === "/dashboard" || path === "/home" || path.startsWith("/home/"),
    },
    netWorth: {
      route: "/net-worth",
      isOpen: (path) =>
        path === "/net-worth" ||
        (path.startsWith("/net-worth/") && path !== "/net-worth/history" && !path.startsWith("/net-worth/history/")),
    },
    cashFlow: { route: "/cash-flow" },
    taxAnalytics: { route: "/tax-analytics" },
    reports: { route: "/reports" },
    estate: { route: "/estate" },
    plans: { route: "/plans" },
  };
  const dialogOpen = () => Boolean(globalThis.document?.querySelector(".v-overlay--active.v-dialog"));
  const requireNoDialog = () => {
    if (dialogOpen()) {
      throw fail("APP_BUSY", "A dialog is open in ProjectionLab. Ask the user to finish or close it, then try again.");
    }
  };

  function accountAllFeatures(stores) {
    const account = stores.get("account");
    if (!account) return null;
    return typeof account.hasAllFeatures === "boolean" ? account.hasAllFeatures : null;
  }

  function isValidSegment(segment) {
    if (typeof segment === "string") {
      return segment.length > 0 && !DISALLOWED_SEGMENTS.has(segment) && !SECRET_KEY_PATTERN.test(segment);
    }
    return typeof segment === "number" && Number.isInteger(segment) && segment >= 0;
  }

  function isMonteCarloStatusPath(path) {
    if (path.length === 2 && (path[1] === "runRevision" || path[1] === "dirty" || path[1] === "rerunRequired")) {
      return true;
    }
    return path.length === 3 && path[1] === "trialResults" && path[2] === "length";
  }

  function isSelectionAllowed(sel) {
    if (!isObject(sel) || typeof sel.id !== "string" || sel.id.length === 0) return false;
    if (typeof sel.store !== "string" || !Object.prototype.hasOwnProperty.call(ALLOWED_ROOTS, sel.store)) return false;
    if (!Array.isArray(sel.path) || sel.path.length === 0 || !sel.path.every(isValidSegment)) return false;
    const root = sel.path[0];
    if (typeof root !== "string" || !ALLOWED_ROOTS[sel.store].has(root)) return false;
    if (sel.store === "monte-carlo" && root === "montecarlo" && sel.path[1] === "trialResults") {
      if (!(sel.path.length === 3 && sel.path[2] === "length" && sel.each === undefined)) return false;
    }
    if (sel.each !== undefined) {
      if (!Array.isArray(sel.each)) return false;
      for (const sub of sel.each) {
        if (!Array.isArray(sub) || sub.length === 0 || !sub.every(isValidSegment)) return false;
      }
    }
    return true;
  }

  function isSelectionGated(storeId, path, allFeatures) {
    if (allFeatures === true) return false;
    const root = path[0];
    if (storeId === "plan" && root === "simulationRun") return true;
    if (storeId === "compare" && root === "compare" && path[1] === "simulationRun") return true;
    if (storeId === "worker" && root === "monteCarloState" && (path.length === 1 || path[1] === "stats")) return true;
    if (storeId === "monte-carlo" && root === "montecarlo" && !isMonteCarloStatusPath(path)) return true;
    return false;
  }

  function stepLookup(target, segment, isRoot) {
    if (target === null || target === undefined || typeof target !== "object") return { found: false, value: undefined };
    if (Array.isArray(target)) {
      if (typeof segment !== "number" || !Number.isInteger(segment) || segment < 0 || segment >= target.length) {
        return { found: false, value: undefined };
      }
      return { found: true, value: target[segment] };
    }
    if (typeof segment !== "string") return { found: false, value: undefined };
    const exists = isRoot ? segment in target : Object.prototype.hasOwnProperty.call(target, segment);
    if (!exists) return { found: false, value: undefined };
    const value = target[segment];
    return value === undefined ? { found: false, value: undefined } : { found: true, value };
  }

  function resolvePath(storeObj, path) {
    let cur = storeObj;
    for (let i = 0; i < path.length; i += 1) {
      const seg = path[i];
      if (i === 2 && path[0] === "montecarlo" && path[1] === "trialResults" && seg === "length") {
        if (!Array.isArray(cur)) return { found: false, value: undefined };
        return { found: true, value: cur.length };
      }
      const step = stepLookup(cur, seg, i === 0);
      if (!step.found) return { found: false, value: undefined };
      cur = step.value;
    }
    return { found: true, value: cur };
  }

  function resolveSubpath(item, subpath) {
    let cur = item;
    for (let i = 0; i < subpath.length; i += 1) {
      const step = stepLookup(cur, subpath[i], false);
      if (!step.found) return { found: false, value: undefined };
      cur = step.value;
    }
    return { found: true, value: cur };
  }

  const TOO_LARGE = Symbol("too-large");

  function sanitize(value, apiKey, depth, seen, state, omitKeys) {
    state.nodes += 1;
    if (state.nodes > MAX_NODES) throw TOO_LARGE;
    if (value === null || typeof value === "boolean") return value;
    if (typeof value === "string") {
      return apiKey && value.includes(apiKey) ? value.split(apiKey).join("[REDACTED]") : value;
    }
    if (typeof value === "number") return Number.isFinite(value) ? value : null;
    if (typeof value !== "object" || depth >= MAX_DEPTH) return null;
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
    if (seen.has(value)) return null;
    if (Array.isArray(value)) {
      seen.add(value);
      const out = [];
      for (let i = 0; i < value.length; i += 1) {
        const entry = value[i];
        if (entry === undefined || typeof entry === "function" || typeof entry === "symbol") {
          out.push(null);
        } else {
          out.push(sanitize(entry, apiKey, depth + 1, seen, state, null));
        }
      }
      seen.delete(value);
      return out;
    }
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return null;
    seen.add(value);
    const out = {};
    for (const key of Object.keys(value)) {
      if (SECRET_KEY_PATTERN.test(key)) continue;
      if (omitKeys && omitKeys.has(key)) continue;
      const entry = value[key];
      if (entry === undefined || typeof entry === "function" || typeof entry === "symbol") continue;
      out[key] = sanitize(entry, apiKey, depth + 1, seen, state, null);
    }
    seen.delete(value);
    return out;
  }

  function omittedChildKeys(storeId, path, allFeatures) {
    if (storeId === "monte-carlo" && path.length === 1 && path[0] === "montecarlo") {
      return new Set(["trialResults"]);
    }
    if (allFeatures !== true && storeId === "compare" && path.length === 1 && path[0] === "compare") {
      return new Set(["simulationRun"]);
    }
    return null;
  }

  function readStores(stores, router, select, apiKey) {
    if (!Array.isArray(select)) throw fail("UNKNOWN", "readStores requires a select array.");
    const route = routeString(router);
    const dialog = dialogOpen();
    const allFeatures = accountAllFeatures(stores);
    const values = {};
    let usedBytes = 0;

    for (const sel of select) {
      const id = typeof sel?.id === "string" && sel.id.length > 0 ? sel.id : null;
      if (!isSelectionAllowed(sel)) {
        if (id) values[id] = { ok: false, reason: "not-allowed" };
        continue;
      }
      const storeObj = stores.get(sel.store);
      if (!storeObj) {
        values[sel.id] = { ok: false, reason: "no-store" };
        continue;
      }
      const resolved = resolvePath(storeObj, sel.path);
      const gated = isSelectionGated(sel.store, sel.path, allFeatures);
      if (!resolved.found || (gated && resolved.value === null)) {
        values[sel.id] = { ok: false, reason: "missing" };
        continue;
      }
      if (gated) {
        values[sel.id] = { ok: false, reason: "gated" };
        continue;
      }

      try {
        const state = { nodes: 0 };
        const seen = new WeakSet();
        let output;
        if (sel.each !== undefined) {
          if (!Array.isArray(resolved.value)) {
            values[sel.id] = { ok: false, reason: "missing" };
            continue;
          }
          output = resolved.value.map((item) =>
            sel.each.map((subpath) => {
              const sub = resolveSubpath(item, subpath);
              if (!sub.found) return null;
              return sanitize(sub.value, apiKey, 0, seen, state, null);
            }),
          );
        } else {
          const omit = omittedChildKeys(sel.store, sel.path, allFeatures);
          output = sanitize(resolved.value, apiKey, 0, seen, state, omit);
        }
        const serialized = JSON.stringify(output);
        const bytes = serialized ? serialized.length : 4;
        if (usedBytes + bytes > MAX_BYTES) {
          values[sel.id] = { ok: false, reason: "too-large" };
          continue;
        }
        usedBytes += bytes;
        values[sel.id] = { ok: true, value: output };
      } catch (err) {
        if (err === TOO_LARGE) {
          values[sel.id] = { ok: false, reason: "too-large" };
        } else {
          throw err;
        }
      }
    }

    return { route, dialogOpen: dialog, allFeatures, values };
  }

  function isScreenOpen(spec, path) {
    if (spec.isOpen) return spec.isOpen(path);
    return path === spec.route || path.startsWith(`${spec.route}/`);
  }

  async function openScreen(router, screen) {
    const path = requireRoutePath(router);
    const spec = Object.prototype.hasOwnProperty.call(SCREENS, screen) ? SCREENS[screen] : null;
    if (!spec) throw fail("UNKNOWN", `Not a screen this tool opens: ${screen}`);
    if (isScreenOpen(spec, path)) return { moved: false, route: path };
    requireNoDialog();
    // Deliberately does not block on Compare/What If so read tools such as
    // projectionlab_get_projection can still open /plan/overview.
    await router.push(spec.route);
    return { moved: true, route: requireRoutePath(router) };
  }

  async function selectPlan(stores, router, planId) {
    if (typeof planId !== "string" || planId.length === 0) {
      throw fail("INVALID_INPUT", "selectPlan requires a non-empty planId.");
    }
    requireNoDialog();
    const compareStore = stores.get("compare");
    // The only guard against switching plans out from under Compare or What If,
    // so an unreadable compare state must refuse rather than assume "not comparing".
    if (!compareStore || typeof compareStore.isComparing !== "boolean") {
      throw unavailable("compare state");
    }
    const comparing = compareStore.isComparing === true || compareStore?.compare?.active === true;
    const whatIf = compareStore.isWhatIf === true;
    if (comparing || whatIf) {
      throw fail(
        "APP_BUSY",
        whatIf
          ? "ProjectionLab is in What If mode. Ask the user to keep or revert the What If before switching plans."
          : "ProjectionLab is in Compare mode. Ask the user to leave Compare mode before switching plans.",
      );
    }
    if (monteCarloRunning(stores)) {
      throw fail("RUN_IN_PROGRESS", "A Chance of Success run is in progress. Wait for it to finish before switching plans.");
    }
    const planStore = stores.get("plan");
    if (!planStore) throw unavailable("no plan store");
    const previousPlan = planSummary(planStore.plan);
    if (previousPlan.id === planId) {
      return { switched: false, previousPlan, activePlan: previousPlan, route: requireRoutePath(router) };
    }
    if (typeof planStore.selectPlan !== "function") throw unavailable("planStore.selectPlan is unavailable");
    const ok = await planStore.selectPlan(planId);
    if (ok === false) {
      throw fail("INVALID_INPUT", `Plan ${planId} could not be selected in ProjectionLab.`);
    }
    const nextObj = planStore.plan;
    if (!isObject(nextObj) || nextObj.id !== planId) {
      throw unavailable(`could not select plan ${planId}`);
    }
    const activePlan = planSummary(nextObj);
    // Re-read after the switch so any navigation triggered by plan selection is reflected.
    const route = requireRoutePath(router);
    return { switched: true, previousPlan, activePlan, route };
  }

  function monteCarloRunning(stores) {
    // Refuse when the worker's running flag is unreadable: startMonteCarlo
    // needs it because Run is only read-only while running, and selectPlan
    // needs it so switching plans never interrupts or discards an active run.
    const running = stores.get("worker")?.monteCarloState?.running;
    if (typeof running !== "boolean") throw unavailable("Chance of Success run state");
    return running;
  }

  function startMonteCarlo(stores, router) {
    const path = requireRoutePath(router);
    if (!isChanceOfSuccessScreen(path)) throw fail("RUN_UNAVAILABLE", "The Chance of Success screen is not open.");
    requireNoDialog();
    if (monteCarloRunning(stores)) throw fail("RUN_IN_PROGRESS", "A Chance of Success run is already in progress.");
    const buttons = [...globalThis.document.querySelectorAll('button[aria-label="Run"], button[aria-label="Re-run"]')];
    const button = buttons.find((candidate) => !candidate.disabled && candidate.getClientRects().length > 0);
    if (!button) throw fail("RUN_UNAVAILABLE", "ProjectionLab's Run button is missing or disabled.");
    const plan = planSummary(stores.get("plan")?.plan);
    const mcObj = stores.get("monte-carlo")?.montecarlo;
    const runRevisionBefore = isObject(mcObj) && isNumber(mcObj.runRevision) ? mcObj.runRevision : null;
    button.click();
    return { pressed: button.getAttribute("aria-label"), runRevisionBefore, plan, route: path };
  }

  try {
    const [options = {}] = Array.isArray(request.params) ? request.params : [];
    const api = await waitForApi(15_000);
    await api.validateApiKey({ key: options.key });
    const { stores, router } = app();
    const apiKey = typeof options.key === "string" ? options.key : "";
    let result;
    if (request.method === "readStores") result = readStores(stores, router, options.select, apiKey);
    else if (request.method === "openScreen") result = await openScreen(router, options.screen);
    else if (request.method === "startMonteCarlo") result = startMonteCarlo(stores, router);
    else if (request.method === "selectPlan") result = await selectPlan(stores, router, options.planId);
    else throw new Error(`Not a wire protocol method: ${request.method}`);
    return { ok: true, result };
  } catch (error) {
    return { ok: false, error: { code: classifyError(error), message: error instanceof Error ? error.message : String(error) } };
  }
}
