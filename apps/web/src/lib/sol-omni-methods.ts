import { randomBytes } from "node:crypto";
import { z } from "zod";
import { boundedBody } from "./inspiration/config";
import { pilotAccount } from "./sol-pilot-binding";
import { isCurrentOmniReader, readOmniSecret } from "./sol-omni-reader";
import {
  OMNI_ORIGIN_HASH, OmniMethodKey, detailHash, methodKey, modelDetail, observationHash,
  omniDetail, omniDigest, omniHits, omniRead, omniSearch, sameMethod,
} from "./sol-omni-methods-protocol";

export { OmniMethodKey };
export type OmniScope = { workspaceId: string; userId: string; projectId: string };
type Access = "research" | "probe";
type Options = { signal?: AbortSignal; deadline?: number; validateTask?: () => Promise<void> };
type ToolOptions = Options & {
  scope: OmniScope;
  validateTask: () => Promise<void>;
  remember: (keys: OmniMethodKey[]) => Promise<void>;
};
const recipient = z.object({
  kind: z.literal("library"), origin: z.literal("https://df-2-sol-brandai-platform.geole.me"),
  library_id: z.literal("deepflare-sol-methods-preview"),
}).strict();

// The preview library and its dedicated reader have no fallback to the asset
// archive, model credentials or workbench cookies. Safe to check on Web.
function previewLibrary(workspaceId: string, userId: string, access: Access = "research") {
  const e = process.env;
  const enabled = e.SOL_OMNI_METHODS_ENABLED === "true" ||
    (access === "probe" && e.SOL_OMNI_METHODS_PROBE_ENABLED === "true");
  if (!enabled || e.VITE_GIT_BRANCH !== "df-2-sol" ||
      e.NOVART_DATA_SCOPE !== "novart_preview_df_2_sol" || e.BRANDAI_QUEUE_PREFIX !== "brandai-df-2-sol" ||
      !workspaceId || workspaceId.includes(",") || e.DEEPFLARE_V2_WORKSPACE_IDS?.trim() !== workspaceId ||
      !pilotAccount(workspaceId, userId) || !/^[a-zA-Z0-9_-]{1,80}$/.test(e.SOL_PILOT_BINDING_ID ?? "") || e.SOL_DSH_ENABLED !== "1" ||
      !e.SOL_OMNI_METHODS_ORIGIN || omniDigest(e.SOL_OMNI_METHODS_ORIGIN) !== OMNI_ORIGIN_HASH) return null;
  try {
    return recipient.parse(JSON.parse(e.SOL_OMNI_METHODS_RECIPIENT ?? ""));
  } catch { return null; }
}

function binding({ workspaceId, userId, projectId }: OmniScope, access: Access = "research") {
  const library = previewLibrary(workspaceId, userId, access);
  if (!library || !projectId) return null;
  const identity = JSON.stringify([OMNI_ORIGIN_HASH, library, process.env.SOL_PILOT_BINDING_ID,
    workspaceId, userId, projectId]);
  return omniDigest(access === "probe" ? "probe:" + identity : identity);
}

export function omniMethodsEnabled(scope: OmniScope) {
  return !!binding(scope);
}

export function omniProbeEnabled(scope: OmniScope) {
  return !!binding(scope, "probe");
}

// This only validates a local binding. A positive result must never be used as
// proof that Omni still grants access to the referenced material.
export function omniMethodKeysBound(scope: OmniScope, keys: readonly OmniMethodKey[]) {
  if (!Array.isArray(keys)) return false;
  if (!keys.length) return true;
  const hash = binding(scope);
  return !!hash && keys.every(key => OmniMethodKey.safeParse(key).success && key.bindingHash === hash);
}

function workerReader() {
  const e = process.env;
  const file = e.SOL_OMNI_METHODS_READ_TOKEN_FILE, sha = e.SOL_OMNI_METHODS_READ_TOKEN_SHA256;
  return file && sha && isCurrentOmniReader({file, sha}) ? { file, sha } : null;
}

export function omniWorkerMethodsEnabled(scope: OmniScope) {
  return omniMethodsEnabled(scope) && !!workerReader();
}

// A search, its follow-up reads and each verification batch must run with
// one reader identity. A rotated reader can start a fresh turn or verification.
function sameReader(expected: ReturnType<typeof workerReader>) {
  const current = workerReader();
  return !!expected && current?.file === expected.file && current.sha === expected.sha;
}

// Check the deployment before touching the outbox, even when invoked from
// a stale queued job. Project membership is checked independently per ticket.
export function omniVerificationWorkerWorkspace() {
  const workspaceId = process.env.DEEPFLARE_V2_WORKSPACE_IDS?.trim() ?? "";
  return previewLibrary(workspaceId, process.env.SOL_PILOT_USER_ID ?? "") && workerReader() ? workspaceId : null;
}

// Check the mounted reader before reserving text for a method request. No
// network probe, no secret in the result, and no cached grant for later GETs.
export async function omniReaderReady(scope: OmniScope): Promise<boolean> {
  const expected = binding(scope);
  const reader = workerReader();
  if (!expected || !reader) return false;
  try {
    if (!await readOmniSecret(reader)) return false;
    return sameReader(reader) && binding(scope) === expected;
  } catch {
    return false;
  }
}

type Failure = "disabled" | "denied" | "unavailable" | "stale" | "limit" | "invalid_request" | "invalid_query";
export type OmniMethodOutcome = Failure | "empty" | "read" | "searched" | "skipped";
type ResponseData = { ok: false; status: Failure } | { ok: true; data: unknown };
const remaining = (o: Options) => (o.signal?.aborted ? 0 : (o.deadline ?? Infinity) - Date.now());
const route = (key: OmniMethodKey) => "/" + key.methodId + "?version=" + key.version;

async function get(scope: OmniScope, expected: string, path: string, options: Options, allowance: number,
  access: Access = "research"): Promise<ResponseData> {
  const reader = workerReader();
  if (!reader || binding(scope, access) !== expected) return { ok: false, status: "disabled" };
  const timeout = Math.floor(Math.min(2000, remaining(options), allowance));
  if (!(timeout > 0)) return { ok: false, status: "limit" };
  const timer = AbortSignal.timeout(timeout);
  const signal = options.signal ? AbortSignal.any([options.signal, timer]) : timer;
  try {
    const token = await readOmniSecret(reader);
    if (!token) return { ok: false, status: "disabled" };
    signal.throwIfAborted();
    const valid = () => sameReader(reader) && binding(scope, access) === expected;
    if (!valid()) return { ok: false, status: "disabled" };
    const res = await fetch(process.env.SOL_OMNI_METHODS_ORIGIN + "/knowledge/emergence/v1/methods" + path, {
      method: "GET", redirect: "error", cache: "no-store", credentials: "omit", signal,
      headers: { Authorization: "Bearer " + token, Accept: "application/json" },
    });
    if (res.status !== 200 || res.redirected || !/^application\/json(?:\s*;|$)/i.test(res.headers.get("content-type") ?? "") ||
        !/(?:^|,)\s*no-store\s*(?:,|$)/i.test(res.headers.get("cache-control") ?? "")) {
      await res.body?.cancel();
      const status = res.status === 401 || res.status === 403 ? "denied"
        : res.status === 404 && path.startsWith("/") ? "stale"
        : res.status === 422 ? (path.startsWith("/") ? "invalid_request" : "invalid_query")
        : "unavailable";
      return { ok: false, status };
    }
    const bytes = await boundedBody(res, 128 * 1024);
    signal.throwIfAborted();
    const data: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (JSON.stringify(data).includes(token) || !valid()) return { ok: false, status: "unavailable" };
    return { ok: true, data };
  } catch {
    // No request, URL, query, credential, response body or nested error escapes.
    return { ok: false, status: "unavailable" };
  }
}

/**
 * One map per task turn. Only this closure can resolve a model's temporary
 * handle. The host persists the exact scope BEFORE returning text to DSH.
 */
export function createOmniMethodTool(options: ToolOptions) {
  return methodTool(options, "research");
}

// The probe variant is private to the fixed diagnostic below. A DSH tool
// caller cannot opt into it, even if it can control all search arguments.
function methodTool(options: ToolOptions, access: Access) {
  const { scope, validateTask, remember } = options;
  const expected = binding(scope, access);
  const reader = workerReader();
  const hits = new Map<string, OmniMethodKey>();
  const reads = new Set<string>();
  let searched = false;
  let empty = false;
  let stopped: Failure | undefined;
  let allowance = 5000;
  const current = () => !!expected && binding(scope, access) === expected && sameReader(reader) && remaining(options) > 0;
  const stop = (status: Failure) => ({ status: stopped ??= status });
  // Serialize tool frames, including duplicate/concurrent calls, so the GET
  // budget excludes model thinking time but cannot be spent twice.
  let tail = Promise.resolve();
  function enqueue<T>(call: () => Promise<T>) {
    const job = tail.then(async () => {
      if (stopped) return { status: stopped };
      if (!current()) return stop("disabled");
      return call();
    });
    tail = job.then(() => {}, () => { stopped = "denied"; });
    return job;
  }

  async function request(path: string): Promise<ResponseData> {
    await validateTask();
    if (!current()) return { ok: false, status: "disabled" };
    const start = performance.now();
    const response = await get(scope, expected!, path, options, allowance, access);
    allowance -= performance.now() - start;
    if (!current()) return { ok: false, status: "disabled" };
    await validateTask();
    return current() ? response : { ok: false, status: "disabled" };
  }

  async function search(args: unknown) {
    const parsed = omniSearch.safeParse(args);
    if (!parsed.success) return { status: "invalid_query" as const };
    if (searched) return { status: "limit" as const };
    searched = true;
    const query = new URLSearchParams({ q: parsed.data.q, offset: "0", limit: "3" });
    for (const field of ["medium", "constraint", "validation"] as const) {
      const value = parsed.data[field];
      if (value) query.set(field, value);
    }
    const result = await request("?" + query.toString());
    if (!result.ok) return stop(result.status);
    const page = omniHits.safeParse(result.data);
    if (!page.success || page.data.items.some(i => parsed.data.validation && i.validation !== parsed.data.validation))
      return stop("unavailable");
    if (!page.data.items.length) {
      empty = true;
      return { status: "empty" as const, items: [], hasMore: false };
    }
    const keys = page.data.items.map(item => methodKey(expected!, item));
    const items = page.data.items.map(({ problem, design_move, validation, match_reason }) => ({
      methodRef: "M-" + randomBytes(12).toString("hex"), problem, keep: design_move.keep, validation, matchReason: match_reason,
    }));
    const reply = { status: "found" as const, items, hasMore: page.data.has_more };
    if (Buffer.byteLength(JSON.stringify(reply)) > 32 * 1024) return stop("unavailable");
    await remember(keys);
    await validateTask();
    if (!current()) return stop("disabled");
    items.forEach(({ methodRef }, index) => hits.set(methodRef, keys[index]!));
    return reply;
  }

  async function read(args: unknown) {
    const parsed = omniRead.safeParse(args);
    if (!parsed.success) return { status: "invalid_request" as const };
    const { methodRef } = parsed.data;
    const key = hits.get(methodRef);
    if (!key) return { status: "unknown_reference" as const };
    if (reads.has(methodRef) || reads.size >= 2) return { status: "limit" as const };
    reads.add(methodRef);
    const result = await request(route(key));
    if (!result.ok) return stop(result.status);
    const parsedDetail = omniDetail.safeParse(result.data);
    if (!parsedDetail.success) return stop("unavailable");
    const detail = parsedDetail.data;
    if (!sameMethod(key, detail)) return stop("stale");
    const reply = modelDetail(methodRef, detail);
    if (!reply) return stop("unavailable");
    const complete = { ...key, detailHash: detailHash(detail),
      observationHashes: reply.method.evidence.map(item => observationHash(key, item)) };
    await remember([complete]);
    await validateTask();
    if (!current()) return stop("disabled");
    hits.set(methodRef, complete);
    return reply;
  }

  return {
    search: (args: unknown) => enqueue(() => search(args)),
    read: (args: unknown) => enqueue(() => read(args)),
    resolve(methodRef: string) {
      const key = hits.get(methodRef);
      return !stopped && current() && key?.detailHash ? structuredClone(key) : undefined;
    },
    exposedFailed: () => hits.size > 0 && (!!stopped || !current()),
    // Only validated service responses count. The model's claims and even the
    // presence of a tool call in its activity log are insufficient.
    outcome(): OmniMethodOutcome {
      if (stopped) return stopped;
      if (empty) return "empty";
      if ([...hits.values()].some(hit => hit.detailHash)) return "read";
      return hits.size ? "searched" : "skipped";
    },
  };
}

// Exercise the same bounded, read-only path as a planning turn. The diagnostic
// never saves a method, grants plan use or exposes the project or method text.
export async function probeOmniMethodAccess(
  scope: OmniScope, signal: AbortSignal, validate: () => Promise<void>, allowRead: boolean,
): Promise<"connected" | "empty" | "failed" | "search-only"> {
  try {
    const reader = methodTool({ scope, signal, validateTask: validate, remember: async () => {} }, "probe");
    const page = await reader.search({ q: "构图" });
    if (page.status === "empty") return "empty";
    if (page.status !== "found" || !page.items[0]) return "failed";
    if (allowRead !== true) return "search-only";
    const { methodRef } = page.items[0];
    const detail = await reader.read({ methodRef });
    return detail.status === "read" && reader.resolve(methodRef) ? "connected" : "failed";
  } catch {
    return "failed";
  }
}

// Every shown method, including a search hit never opened, must remain readable.
// Call this outside DB transactions, with a fresh check of local access at commit.
export async function recheckOmniMethods(scope: OmniScope, keys: readonly OmniMethodKey[], options: Options = {}): Promise<boolean> {
  if (!omniMethodKeysBound(scope, keys)) return false;
  if (!keys.length) return true;
  const expected = binding(scope);
  const reader = workerReader();
  if (!expected || !reader) return false;
  const byId = new Map<string, OmniMethodKey>();
  for (const key of keys) {
    const prior = byId.get(key.methodId);
    if (prior && (key.searchHash !== prior.searchHash || key.version !== prior.version || key.validation !== prior.validation ||
      (key.detailHash && prior.detailHash && key.detailHash !== prior.detailHash))) return false;
    if (!prior || key.detailHash) byId.set(key.methodId, key);
  }
  const pending = [...byId.values()];
  const limit = Math.min(Date.now() + 5000, options.deadline ?? Infinity);
  try {
    // Bounded parallelism keeps validation independent of the exploration quota.
    for (let i = 0; i < pending.length; i += 3) {
      await options.validateTask?.();
      if (!sameReader(reader)) return false;
      const active = await Promise.all(pending.slice(i, i + 3).map(async key => {
        const result = await get(scope, expected, route(key), options, limit - Date.now());
        if (!result.ok) return false;
        const parsed = omniDetail.safeParse(result.data);
        return parsed.success && sameMethod(key, parsed.data);
      }));
      if (!active.every(Boolean)) return false;
    }
    await options.validateTask?.();
    return !options.signal?.aborted && Date.now() < limit && binding(scope) === expected && sameReader(reader);
  } catch { return false; }
}
