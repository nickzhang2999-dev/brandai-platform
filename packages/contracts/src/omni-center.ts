import { z } from "zod";

export const OmniReceptionPreferences = z.object({
  receiveEnabled: z.boolean(),
  autoSync: z.boolean(),
  intervalMinutes: z.union([z.literal(15), z.literal(30), z.literal(60), z.literal(120)]),
}).strict();
export type OmniReceptionPreferences = z.infer<typeof OmniReceptionPreferences>;

/** Restrictive preferences only. No addresses, credentials, identities or grants are accepted. */
export const OmniPolicy = OmniReceptionPreferences.extend({
  allowSearch: z.boolean(),
  allowRead: z.boolean(),
  allowPlan: z.boolean(),
  allowImages: z.boolean(),
  independentFallback: z.boolean(),
}).strict().refine(p => p.allowSearch || !p.allowRead, "开启方法阅读前请先允许检索。")
  .refine(p => p.allowRead || !p.allowPlan, "允许方案引用前请先允许阅读。");
export type OmniPolicy = z.infer<typeof OmniPolicy>;

const revision = z.number().int().nonnegative().safe();
export const OmniSettings = z.object({ revision, policy: OmniPolicy }).strict();
export type OmniSettings = z.infer<typeof OmniSettings>;
export const OmniCenterAction = z.object({ revision, action: z.enum(["sync", "probe"]) }).strict();
export const OmniCenterAccepted = z.object({ taskId: z.string().min(1) }).strict();

export const OmniProbeInput = z.object({
  userId: z.string().min(1), revision, publisher: z.boolean(), methods: z.boolean(),
  projectId: z.string().min(1).optional(),
}).strict();
export type OmniProbeInput = z.infer<typeof OmniProbeInput>;

export const OmniProbeResult = z.object({
  publisher: z.enum(["connected", "empty", "failed", "disabled", "archive"]),
  methods: z.enum(["connected", "empty", "failed", "disabled", "search-only", "detail-verified"]),
}).strict();
export type OmniProbeResult = z.infer<typeof OmniProbeResult>;

export const OmniReceptionStop = z.enum(["paused", "manual"]);
// Counts are per verified phase, not a prediction of total transfer time.
export const OmniTransferProgress = z.object({
  stage: z.enum(["parts", "images"]),
  completed: z.number().int().nonnegative(),
  total: z.number().int().positive().max(1_000_000),
}).strict().refine(p => p.completed <= p.total && (p.stage !== "parts" || p.total <= 4096));
export type OmniTransferProgress = z.infer<typeof OmniTransferProgress>;
export const OmniCenterTask = z.object({
  id: z.string().min(1),
  progress: OmniTransferProgress.optional(),
  stopReason: OmniReceptionStop.optional(),
  status: z.enum(["PENDING", "RUNNING", "SUCCEEDED", "FAILED"]),
  at: z.string().datetime(),
  message: z.string().max(160).nullable(),
  publisher: z.boolean().nullable().optional(),
  methods: z.boolean().nullable().optional(),
}).strict();
export type OmniCenterTask = z.infer<typeof OmniCenterTask>;

const count = z.number().int().nonnegative();
export const OmniCenter = OmniSettings.extend({
  publisher: z.object({
    source: z.enum(["archive", "publisher", "unconfigured"]),
    enabled: z.boolean(),
    canManage: z.boolean(),
    automaticAllowed: z.boolean(),
    canSync: z.boolean(),
    lastSyncAt: z.string().datetime().nullable(),
    lastWithdrawalAt: z.string().datetime().nullable(),
    lastReceipt: z.object({ added: count, updated: count, removed: count, unchanged: count }).strict().nullable(),
  }).strict(),
  methods: z.object({ configured: z.boolean(), probeOnly: z.boolean().optional() }).strict(),
  canProbe: z.boolean(),
  probe: OmniCenterTask.nullable(),
  sync: OmniCenterTask.nullable(),
}).strict();
export type OmniCenter = z.infer<typeof OmniCenter>;
