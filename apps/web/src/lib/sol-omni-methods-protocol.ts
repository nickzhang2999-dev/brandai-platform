import { createHash } from "node:crypto";
import { SolMethodBasis } from "@brandai/contracts";
import { z } from "zod";

// Pin the one approved HTTPS origin separately from the recipient's own origin.
// Changing a proxy, DNS name or port is an explicit deployment decision.
export const OMNI_ORIGIN_HASH = "432e28d05d7924722273aff7803c24d929149410a6a790e63dc53d5f9006d161";
export const omniDigest = (value: string) => createHash("sha256").update(value).digest("hex");

const digest = z.string().regex(/^[0-9a-f]{64}$/);
const methodId = z.string().regex(/^em_[0-9a-f]{32}$/);
const version = z.number().int().positive().safe();
const validation = z.enum(["hypothesis", "supported_in_context", "contested"]);
const designWord = z.enum([
  "系列", "边光", "留白", "轮廓", "色彩", "对比", "构图", "层级", "字体", "排版", "光影",
  "质感", "背景", "节奏", "对齐", "横幅", "特写", "暗调", "海报", "包装", "摄影", "商品图",
]);

// Only catalog terms may cross the process boundary. Never send the brief,
// free text, a URL, the project name or a browser/model-controlled identifier.
export const omniSearch = z.object({
  q: designWord, medium: z.enum(["海报", "包装", "摄影", "商品图"]).optional(),
  constraint: designWord.optional(), validation: validation.optional(),
}).strict();
export const omniRead = z.object({ methodRef: z.string().regex(/^M-[a-f0-9]{24}$/) }).strict();

export const OmniMethodKey = z.object({
  methodId, version, validation, bindingHash: digest, searchHash: digest, detailHash: digest.optional(),
  observationHashes: z.array(digest).min(1).max(2).optional(),
}).strict().refine(key => !key.observationHashes || !!key.detailHash);
export type OmniMethodKey = z.infer<typeof OmniMethodKey>;

// Only the read-only service projection is acceptable. A desktop response with
// image paths, job IDs, etc. must not reach the model even if returned by mistake.
const plain = z.string().min(1).max(2400).refine(s => s.trim().length > 0 &&
  !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]|(?:https?|file|javascript|data):|<\s*\/?\s*(?:script|system|assistant|tool|iframe)\b/iu.test(s));
const lines = z.array(plain).min(1).max(12);
const summary = z.object({
  method_id: methodId, version, validation, problem: plain, principle: plain,
  design_move: z.object({ keep: plain, vary: lines }).strict(), new_inference: plain, test: plain,
});

export const omniHits = z.object({
  items: z.array(summary.extend({ match_reason: plain }).strict()).max(3),
  has_more: z.boolean(),
}).strict().refine(({ items, has_more }) =>
  (items.length > 0 || !has_more) && new Set(items.map(i => i.method_id)).size === items.length);

// Preserve canonical field order for method digests saved before observation citations.
const observation = z.object({
  role: z.literal("observation"), claim: plain, observation: plain,
  ref: SolMethodBasis.shape.ref, revision: SolMethodBasis.shape.revision, title: plain,
}).strict();

export const omniDetail = summary.extend({
  current_version: version, superseded: z.boolean(), lifecycle: z.enum(["active", "retired", "suspended"]),
  successors: z.array(methodId).max(64), known_before: plain, applies_when: lines, fails_when: lines,
  transfer_example: plain, reason: plain, evidence: z.array(observation).min(1).max(128),
  applications: z.array(z.object({
    role: z.enum(["application_support", "counterexample", "execution_note", "prior_application"]),
  })).max(128),
  application_evidence_count: z.number().int().nonnegative().safe(),
}).strict().refine(item => item.application_evidence_count <= item.applications.length);
export type OmniDetail = z.infer<typeof omniDetail>;

// The observation number is local to a method. Keep only the identifiers'
// digests in the task scope, never the observation or its title.
export function observationHash(key: Pick<OmniMethodKey, "methodId" | "version">,
  { ref, revision }: Pick<z.infer<typeof observation>, "ref" | "revision">) {
  return omniDigest(JSON.stringify([key.methodId, key.version, ref, revision]));
}

// Legacy suggestions cite a method without a particular observation. Never
// infer a specific observation for those, or accept one from an unread hit.
export function methodBasisBound(key: Pick<OmniMethodKey, "methodId" | "version" | "detailHash" | "observationHashes">,
  basis?: z.infer<typeof SolMethodBasis>) {
  return !!key.detailHash && (!basis || !!key.observationHashes?.includes(observationHash(key, basis)));
}

// Canonical ordering comes from the schema. The query-dependent match_reason
// isn't part of the design method and is absent from the detail endpoint.
export function methodKey(bindingHash: string, item: z.infer<typeof summary>): OmniMethodKey {
  return {
    methodId: item.method_id, version: item.version, validation: item.validation, bindingHash,
    searchHash: omniDigest(JSON.stringify(summary.parse(item))),
  };
}

export function sameMethod(key: OmniMethodKey, detail: OmniDetail) {
  return detail.lifecycle === "active" && !detail.superseded &&
    detail.method_id === key.methodId && detail.version === key.version && detail.current_version === key.version &&
    detail.validation === key.validation && key.searchHash === methodKey(key.bindingHash, detail).searchHash &&
    (!key.detailHash || key.detailHash === detailHash(detail)) &&
    (!key.observationHashes || (!!key.detailHash && key.observationHashes.every(hash =>
      detail.evidence.some(item => observationHash(key, item) === hash))));
}

// Include provenance in the digest, not in the task log. Do not bind hidden
// application notes or successor IDs that were never exposed.
export function detailHash(detail: OmniDetail) {
  const { applies_when, fails_when, transfer_example, application_evidence_count, evidence } = detail;
  return omniDigest(JSON.stringify({ applies_when, fails_when, transfer_example, application_evidence_count, evidence }));
}

export function modelDetail(methodRef: string, detail: OmniDetail) {
  const { version, problem, principle, new_inference, design_move, applies_when, fails_when,
    transfer_example, test, validation, application_evidence_count } = detail;
  const evidence: Omit<OmniDetail["evidence"][number], "title">[] = [];
  const reply = {
    status: "read" as const, methodRef,
    method: { version, problem, principle, new_inference, design_move, applies_when, fails_when,
      transfer_example, test, validation, application_evidence_count, evidence },
  };
  // Keep complete conditions and observations. A short later observation
  // can fit even when the first one is too large for the DSH frame.
  let remaining = 32 * 1024 - Buffer.byteLength(JSON.stringify(reply));
  for (const { ref, revision, role, observation, claim } of detail.evidence) {
    const item = { ref, revision, role, observation, claim };
    const bytes = Buffer.byteLength(JSON.stringify(item)) + (evidence.length ? 1 : 0);
    if (bytes > remaining) continue;
    evidence.push(item);
    remaining -= bytes;
    if (evidence.length === 2) break;
  }
  return evidence.length ? reply : null;
}
