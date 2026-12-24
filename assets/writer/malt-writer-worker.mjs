// malt-ts owns this Worker RPC and the internal Go WASM globals it invokes.
// MALT Core supplies algorithms and wire contracts through the pinned Go SDK.
const SUPPORTED_BACKENDS = new Set(["kzg", "ipa"]);
const IPA_PROFILES = new Set(["direct", "compact", "fast"]);
const RPC_FUNCTIONS = Object.freeze({
  validateAuthenticationBatch: "maltValidateAuthenticationBatch",
  validateAuthenticationReceipt: "maltValidateAuthenticationReceipt",
  closeAuthentication: "maltCloseAuthentication",
  discardAuthentication: "maltDiscardAuthentication",
  exportAuthentication: "maltExportAuthentication",
  applyAuthentication: "maltApplyAuthentication",
  importAuthentication: "maltImportAuthentication",
  createAuthentication: "maltCreateAuthentication",
  prepareAuthentication: "maltPrepareAuthentication",
  updateAuthentication: "maltUpdateAuthentication",
});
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

// The Rust module owns the descriptor, digest check, table and all handles.
// Only the KZG writer can opt in. No Go runtime or second instance is needed.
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

function openRustWriter(module) {
  const api = new WebAssembly.Instance(module).exports;
  if (api.malt_abi?.() !== 1 || typeof api.malt_new_kzg !== "function") {
    throw new Error("incompatible Rust KZG writer");
  }
  const context = api.malt_new_kzg();
  if (!context) throw new Error("cannot allocate Rust KZG writer");
  const decoder = new TextDecoder("utf-8", { fatal: true });
  return (op, args) => {
    if (!args.every(arg => arg instanceof Uint8Array && arg.byteLength <= 0x7fffffff)) {
      throw new Error("expected byte arguments representable by a wasm32 Rust slice");
    }
    for (const [slot, bytes] of args.entries()) {
      const ptr = api.malt_input(context, slot, bytes.byteLength);
      if (!ptr) throw new Error("cannot allocate Rust writer input");
      new Uint8Array(api.memory.buffer, ptr, bytes.byteLength).set(bytes);
    }
    const status = api.malt_call(context, op);
    const result = decoder.decode(new Uint8Array(
      api.memory.buffer, api.malt_output(context), api.malt_size(context),
    ));
    if (status !== 0) throw new Error(result);
    return result;
  };
}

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

async function initializeRust(module, options) {
  const { mode } = options;
  if (loadedBackend !== "kzg" || !["background", "eager", "disabled"].includes(mode)) {
    throw new Error("invalid Rust KZG writer options");
  }
  rustCall = openRustWriter(module);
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
  const { backend, profile, module, wasmExecURL } = message;
  requireTarget(backend, profile);
  if (typeof wasmExecURL !== "string" || wasmExecURL.length === 0) {
    throw new Error("wasmExecURL must be a non-empty string");
  }
  try {
    WebAssembly.Module.exports(module);
  } catch {
    throw new Error("module must be a compiled WebAssembly.Module");
  }

  loadedBackend = backend;
  loadedProfile = profile;
  if (message.rustKzg) return initializeRust(module, message.rustKzg);
  await import(wasmExecURL);
  if (typeof globalThis.Go !== "function") {
    throw new Error(`${wasmExecURL} did not install the Go WASM runtime`);
  }

  const go = new globalThis.Go();
  go.argv = ["malt-writer.wasm", `--backend=${backend}`];
  const instance = await WebAssembly.instantiate(module, go.importObject);
  let runtimeFailure;
  void go.run(instance).catch((error) => {
    runtimeFailure = error;
    ready = false;
    postFailure(backend, new Error(`Go WASM runtime failed: ${errorMessage(error)}`));
  });

  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    if (runtimeFailure) {
      throw runtimeFailure;
    }
    if (globalThis.maltWriterReady) {
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  if (!globalThis.maltWriterReady) {
    throw new Error("timed out waiting for the MALT writer runtime");
  }
  if (globalThis.maltWriterInitError) {
    throw new Error(`MALT writer initialization failed: ${globalThis.maltWriterInitError}`);
  }
  if (globalThis.maltWriterLoadedBackend !== backend) {
    throw new Error(
      `MALT writer loaded backend ${JSON.stringify(globalThis.maltWriterLoadedBackend)}, expected ${JSON.stringify(backend)}`,
    );
  }
  if (globalThis.maltWriterLoadedProfile !== profile) {
    throw new Error(
      `MALT writer loaded profile ${JSON.stringify(globalThis.maltWriterLoadedProfile)}, expected ${JSON.stringify(profile)}`,
    );
  }
  for (const functionName of Object.values(RPC_FUNCTIONS)) {
    if (typeof globalThis[functionName] !== "function") {
      throw new Error(`MALT writer did not register ${functionName}`);
    }
  }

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
  const functionName = RPC_FUNCTIONS[method];
  if (!functionName) {
    throw new Error(`unsupported writer method ${JSON.stringify(method)}`);
  }
  if (!Array.isArray(args)) {
    throw new Error("request args must be an array");
  }
  if (rustCall) {
    const call = RUST_CALLS.get(method);
    if (!call || call[1] !== args.length) throw new Error("invalid Rust writer request");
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
  if (typeof globalThis[functionName] !== "function") throw new Error(`loaded Core release does not support ${method}`);
  return globalThis[functionName](...args);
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
