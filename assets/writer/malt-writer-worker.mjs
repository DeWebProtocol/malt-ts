// One backend per Rust Core context. The module owns the table and all handles.
const SUPPORTED_BACKENDS = new Set(["kzg", "ipa"]);
const IPA_PROFILES = new Set(["direct", "compact", "fast"]);
const STATEFUL_RPC_METHODS = new Set([
  "createAuthentication",
  "importAuthentication",
  "applyAuthentication",
  "exportAuthentication",
  "discardAuthentication",
  "closeAuthentication",
]);

let initialized = false;
let ready = false;
let loadedBackend;
let loadedProfile = "";
let sessionRequestQueue = Promise.resolve();

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

function postFailure(backend, error) {
  self.postMessage({
    type: "failed",
    backend,
    profile: loadedProfile,
    error: errorMessage(error),
  });
}

function requireTarget(backend, profile) {
  if (!SUPPORTED_BACKENDS.has(backend)) {
    throw new Error(`unsupported writer backend ${JSON.stringify(backend)}`);
  }
  if (backend === "kzg" && profile !== "") {
    throw new Error("KZG writer must not select an IPA committer profile");
  }
  if (backend === "ipa" && !IPA_PROFILES.has(profile)) {
    throw new Error(`unsupported IPA committer profile ${JSON.stringify(profile)}`);
  }
}

function requireMessageTarget(message) {
  for (const field of ["backend", "profile"]) {
    if (!Object.hasOwn(message, field)) {
      throw new Error(`Worker message is missing ${field}`);
    }
  }
  if (message.backend !== loadedBackend || message.profile !== loadedProfile) {
    throw new Error(
      `Worker message targets ${JSON.stringify(message.backend)}/${JSON.stringify(message.profile)}, ` +
        `loaded ${JSON.stringify(loadedBackend)}/${JSON.stringify(loadedProfile)}`,
    );
  }
}

const RUST_CALLS = new Map([
  ["prepareAuthentication", [1, 1]],
  ["updateAuthentication", [2, 2]],
  ["createAuthentication", [3, 1]],
  ["importAuthentication", [4, 1]],
  ["applyAuthentication", [5, 2]],
  ["exportAuthentication", [6, 1]],
  ["discardAuthentication", [7, 1]],
  ["closeAuthentication", [8, 0]],
  ["validateAuthenticationBatch", [9, 1]],
  ["validateAuthenticationReceipt", [10, 2]],
]);
let rustCall;

async function downloadTable(url, length) {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 120_000);
  try {
    const response = await fetch(url, { signal: abort.signal });
    if (!response.ok || !response.body) throw new Error(`KZG table HTTP ${response.status}`);
    // Bound decoded bytes even for compressed or chunked responses.
    const reader = response.body.getReader();
    const table = new Uint8Array(length);
    let offset = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value.length > length - offset) throw new Error("oversized KZG table");
      table.set(value, offset);
      offset += value.length;
    }
    if (offset !== length) throw new Error("truncated KZG table");
    return table;
  } finally {
    clearTimeout(timer);
    abort.abort();
  }
}

async function installTable({ wasmURL, tableURL, workerURL }, meta) {
  try {
    // Blob/data URLs have no sibling directory. In that case the Worker
    // directory also serves as the base for the default table filename.
    // Use the configured URL even when the HTTP server redirects the Worker.
    const filename = `kzg-precomputed.${meta.sha256}.bin`;
    const url = tableURL !== undefined
      ? new URL(tableURL, workerURL)
      : new URL(filename, /^(blob|data):/i.test(wasmURL) ? workerURL : wasmURL);
    const bytes = await downloadTable(url, meta.length);
    rustCall(17, [bytes]);
    return { kzgPrecompute: "ready" };
  } catch (error) {
    if (error instanceof WebAssembly.RuntimeError) throw error;
    return { kzgPrecompute: "fallback", precomputeError: errorMessage(error) };
  }
}

async function initializeKzg(options) {
  const { mode } = options;
  if (loadedBackend !== "kzg" || !["background", "eager", "disabled"].includes(mode)) {
    throw new Error("invalid Rust KZG writer options");
  }
  const meta = JSON.parse(rustCall(16, []));
  if (meta.format !== "malt.kzg4096.shifted-12" || meta.length !== 4096 * 21 * 96 ||
      !/^[0-9a-f]{64}$/.test(meta.sha256) || meta.installed !== false) {
    throw new Error("incompatible Rust KZG table descriptor");
  }
  const target = { backend: "kzg", profile: "" };
  const initial = mode === "eager"
    ? await installTable(options, meta)
    : { kzgPrecompute: mode === "disabled" ? "disabled" : "loading" };
  ready = true;
  self.postMessage({ type: "ready", ...target, ...initial });
  if (mode === "background") {
    const result = await installTable(options, meta);
    self.postMessage({ type: "precompute", ...target, ...result });
  }
}

async function initialize(message) {
  if (initialized) {
    throw new Error("MALT writer Worker is already initialized");
  }
  initialized = true;

  for (const field of ["backend", "profile"]) {
    if (!Object.hasOwn(message, field)) {
      throw new Error(`Worker initialize message is missing ${field}`);
    }
  }
  const { backend, profile, module, hostURL } = message;
  requireTarget(backend, profile);
  try {
    WebAssembly.Module.exports(module);
  } catch {
    throw new Error("module must be a compiled WebAssembly.Module");
  }

  loadedBackend = backend;
  loadedProfile = profile;
  const { openHost } = await import(hostURL);
  rustCall = openHost(new WebAssembly.Instance(module).exports, backend, profile);
  if (backend === "kzg") return initializeKzg(message.kzg ?? { mode: "disabled" });
  ready = true;
  self.postMessage({ type: "ready", backend, profile });
}

async function handleRequest(message) {
  const { id, method, args } = message;
  requireMessageTarget(message);
  if (!ready) {
    throw new Error(`${loadedBackend ?? "uninitialized"} writer is not ready`);
  }
  if (!Number.isSafeInteger(id) || id < 1) {
    throw new Error("request id must be a positive safe integer");
  }
  const call = RUST_CALLS.get(method);
  if (!call || !Array.isArray(args) || call[1] !== args.length) throw new Error("invalid Rust writer request");
  try {
    return rustCall(call[0], args);
  } catch (error) {
    if (error instanceof WebAssembly.RuntimeError) {
      ready = false;
      postFailure(loadedBackend, error);
    }
    throw error;
  }
}

function postResponse(message, task) {
  void task.then(
    (result) => {
      self.postMessage({
        type: "response",
        backend: loadedBackend,
        profile: loadedProfile,
        id: message.id,
        result,
      });
    },
    (error) => {
      self.postMessage({
        type: "response",
        backend: loadedBackend,
        profile: loadedProfile,
        id: message.id,
        error: errorMessage(error),
      });
    },
  );
}

self.addEventListener("message", (event) => {
  const message = event.data;
  if (!message || typeof message !== "object") {
    postFailure(loadedBackend, new Error("Worker message must be an object"));
    return;
  }
  if (message.type === "initialize") {
    void initialize(message).catch((error) => {
      ready = false;
      postFailure(message.backend, error);
    });
    return;
  }
  if (message.type !== "request") {
    postFailure(loadedBackend, new Error(`unsupported Worker message ${JSON.stringify(message.type)}`));
    return;
  }

  if (STATEFUL_RPC_METHODS.has(message.method)) {
    const task = sessionRequestQueue.then(() => handleRequest(message));
    sessionRequestQueue = task.then(
      () => undefined,
      () => undefined,
    );
    postResponse(message, task);
    return;
  }
  postResponse(message, handleRequest(message));
});
