import { z } from 'zod';
import { OmniReceptionPreferences, OmniReceptionStop, OmniTransferProgress } from './omni-center';

export const InspirationId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/);
export const InspirationSourceLibrary = z.object({ id: InspirationId, kind: z.enum(['SHARED', 'WORKSPACE']) });
export type InspirationSourceLibrary = z.infer<typeof InspirationSourceLibrary>;
export const InspirationLibraryCreateInput = z.object({ libraryId: InspirationId, ownerId: z.string().min(1).max(128), workspaceId: z.string().min(1).max(128).optional() }).strict();
export type InspirationLibraryCreateInput = z.infer<typeof InspirationLibraryCreateInput>;
export const InspirationLibraryCreateResult = z.object({ sourceLibrary: InspirationSourceLibrary, created: z.boolean() });
export type InspirationLibraryCreateResult = z.infer<typeof InspirationLibraryCreateResult>;
export const InspirationCaseCard = z.object({
  libraryId: InspirationId.optional(),
  caseId: InspirationId, revision: z.number().int().positive(), title: z.string(), summary: z.string(), brandOrTeam: z.string(), analysisAllowed: z.boolean(),
  imageResearchAllowed: z.boolean().optional(),
  tags: z.record(z.array(z.string())),
  contentType: z.enum(['advertisement','reference','unknown']).optional(),
  taxonomyStatus: z.enum(['reviewed','provided','legacy']).optional(),
  images: z.array(z.object({ imageId: InspirationId, url: z.string(), sourceId: InspirationId.optional() })),
  sources: z.array(z.object({ sourceId: InspirationId, url: z.string() })),
  claims: z.array(z.object({ claimId: InspirationId, kind: z.enum(['author_statement','media_statement','visual_observation','analysis_inference']), text: z.string(), sourceIds: z.array(InspirationId), imageIds: z.array(InspirationId) })),
});
export type InspirationCaseCard = z.infer<typeof InspirationCaseCard>;
export const InspirationSyncChannel = z.object({
  state: z.enum(['disabled','unconfigured','unknown','healthy','stale','error']),
  lastAttemptAt: z.string().datetime().nullable(), lastSuccessAt: z.string().datetime().nullable(), lastFailureAt: z.string().datetime().nullable(),
  error: z.string().nullable(),
});
export type InspirationSyncChannel = z.infer<typeof InspirationSyncChannel>;
const InspirationReceiveSource = z.enum(['archive','publisher','unconfigured']);
const receiptCount = z.number().int().nonnegative().safe();
export const InspirationReceiveReceipt = z.object({
  source: z.enum(['archive','publisher']),
  fromReleaseId: InspirationId.nullable(), toReleaseId: InspirationId.nullable(),
  added: receiptCount, updated: receiptCount, removed: receiptCount, unchanged: receiptCount,
  newImages: receiptCount.nullable(), initializedImages: receiptCount.nullable(),
}).strict();
export type InspirationReceiveReceipt = z.infer<typeof InspirationReceiveReceipt>;
export const InspirationReceptionUpdate = OmniReceptionPreferences.extend({
  revision: receiptCount, libraryId: InspirationId,
}).strict();
export type InspirationReceptionUpdate = z.infer<typeof InspirationReceptionUpdate>;
export const InspirationReceptionSaved = z.object({ revision: receiptCount }).strict();
export type InspirationReceptionSaved = z.infer<typeof InspirationReceptionSaved>;
const InspirationReception = OmniReceptionPreferences.extend({
  revision: receiptCount, automaticAllowed: z.boolean(), canManage: z.boolean(),
  lastSyncAt: z.string().datetime().nullable(), lastReceipt: InspirationReceiveReceipt.nullable(),
  history: z.array(z.object({
    stopReason: OmniReceptionStop.optional(),
    id: z.string(), status: z.enum(['SUCCEEDED','FAILED']), updatedAt: z.string().datetime(),
    receipt: InspirationReceiveReceipt.nullable(), error: z.string().nullable(),
  }).strict()).max(5),
}).strict();
export const InspirationChatQuota = z.object({
  tenantLimit: z.number().int().min(1).max(10000), tenantRemaining: receiptCount,
  userLimit: z.number().int().min(1).max(10000), userRemaining: receiptCount,
  resetAt: z.string().datetime(),
}).strict();
export type InspirationChatQuota = z.infer<typeof InspirationChatQuota>;
export const InspirationSyncStatus = z.object({
  source: InspirationReceiveSource.optional(),
  content: InspirationSyncChannel, withdrawals: InspirationSyncChannel,
  activeManifestHash: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
  withdrawalHash: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
});
export type InspirationSyncStatus = z.infer<typeof InspirationSyncStatus>;
export const InspirationReceiveStatus = z.object({
  reception: InspirationReception.optional(),
  source: InspirationReceiveSource.optional(), chatQuota: InspirationChatQuota.optional(),
  enabled: z.boolean(), configured: z.boolean(), mode: z.enum(['manual', 'automatic']), canReceive: z.boolean(),
  sourceLibrary: InspirationSourceLibrary.nullable().optional(), canReceiveReason: z.string().nullable().optional(),
  canInitializeSharedLibrary: z.boolean().optional(),
  task: z.object({
    stopReason: OmniReceptionStop.optional(),
    progressMessage: z.string().min(1).max(160).optional(),
    progress: OmniTransferProgress.optional(),
    receipt: InspirationReceiveReceipt.nullable().optional(),
    id: z.string(), status: z.enum(['PENDING', 'RUNNING', 'SUCCEEDED', 'FAILED']), error: z.string().nullable(),
    createdAt: z.string().datetime(), updatedAt: z.string().datetime(), expiresAt: z.string().datetime().nullable(),
  }).nullable(),
});
export type InspirationReceiveStatus = z.infer<typeof InspirationReceiveStatus>;
export const InspirationListResponse = z.object({
  sourceLibrary: InspirationSourceLibrary.nullable().optional(),
  enabled: z.boolean(), syncConfigured: z.boolean(), activeRelease: z.object({ id: InspirationId, sequence: z.number().int(), createdAt: z.string() }).nullable(),
  caseCount: z.number().int(), withdrawalSequence: z.number().int(), lastSyncAt: z.string().nullable(), error: z.string().nullable(),
  cases: z.array(InspirationCaseCard), searchMode: z.enum(['keyword-tags','hybrid']),
  // A filtered list may be shorter than caseCount on purpose. Without these two
  // fields the browser cannot tell "nothing else matched" from "there is more",
  // and a truncated page silently reads as the whole library.
  matchedCount: z.number().int().nonnegative().optional(),
  hasMore: z.boolean().optional(),
  nextCursor: z.string().nullable().optional(),
  syncStatus: InspirationSyncStatus.optional(),
});
export type InspirationListResponse = z.infer<typeof InspirationListResponse>;
export const InspirationSelectedImage = z.object({libraryId:InspirationId.optional(),caseId:InspirationId,imageId:InspirationId,revision:z.number().int().positive()}).strict();
export const InspirationChatInput = z.object({ libraryId: InspirationId.optional(), requestId: z.string().uuid(), question: z.string().trim().min(1).max(3000), conversationId: z.string().uuid().optional(), caseIds: z.array(InspirationId).max(8).optional(),selectedImages:z.array(InspirationSelectedImage).max(2).optional() }).strict();
export type InspirationChatInput = z.infer<typeof InspirationChatInput>;
// Read-only lookup of an accepted question. Answers and citations are still
// read through conversation history, including the current withdrawal checks.
export const InspirationChatReceipt = z.object({
  requestId: InspirationChatInput.shape.requestId, id: InspirationId, conversationId: z.string().uuid(),
}).strict();
export type InspirationChatReceipt = z.infer<typeof InspirationChatReceipt>;
// The persisted cancellation reason also identifies older cancelled turns.
export const INSPIRATION_CHAT_CANCELLED = "用户取消了本轮回答。";
export const InspirationChatState = z.object({
  sourceLibrary: InspirationSourceLibrary.nullable().optional(), id: z.string(), conversationId: z.string(),
  status: z.enum(['PENDING','RUNNING','SUCCEEDED','FAILED']),
  outcome: z.enum(['answered','no_match','unavailable','unknown']).optional(),
  question: z.string(), answer: z.string().nullable(), citations: z.array(InspirationCaseCard),
  error: z.string().nullable(), createdAt: z.string(),
});
export type InspirationChatState = z.infer<typeof InspirationChatState>;
export const InspirationBookmarkInput = z.object({ libraryId: InspirationId.optional(), caseId: InspirationId, revision: z.number().int().positive(), projectId: z.string().min(1).max(128).optional(), note: z.string().trim().max(2000).default('') }).strict();
export const InspirationBookmark = z.object({ libraryId: InspirationId.optional(), id: z.string(), caseId: InspirationId, revision: z.number().int().positive(), projectId: z.string().nullable(), note: z.string(), case: InspirationCaseCard.nullable(), unavailable: z.boolean() });
export type InspirationBookmark = z.infer<typeof InspirationBookmark>;

export const InspirationFeedbackKind = z.enum(['IRRELEVANT','ANALYSIS_ERROR','UNSUPPORTED_CITATION','BROKEN_IMAGE']);
export const InspirationFeedbackInput = z.object({libraryId:InspirationId.optional(),caseId:InspirationId,revision:z.number().int().positive(),kind:InspirationFeedbackKind,note:z.string().trim().max(1000).default('')}).strict();
export type InspirationFeedbackInput = z.infer<typeof InspirationFeedbackInput>;
export const InspirationFeedback = z.object({libraryId:InspirationId.optional(),id:z.string(),caseId:InspirationId,revision:z.number().int().positive(),kind:InspirationFeedbackKind,note:z.string(),status:z.enum(['OPEN','RESOLVED']),createdAt:z.string(),caseTitle:z.string().nullable(),unavailable:z.boolean()});
export type InspirationFeedback = z.infer<typeof InspirationFeedback>;
export const InspirationFeedbackList = z.object({items:z.array(InspirationFeedback),scope:z.enum(['mine','review']),canReview:z.boolean()});
export type InspirationFeedbackList = z.infer<typeof InspirationFeedbackList>;
export const InspirationFeedbackUpdate = z.object({status:z.enum(['OPEN','RESOLVED'])}).strict();
export const InspirationActivityItem=z.object({id:z.string(),conversationId:z.string(),status:z.enum(['PENDING','RUNNING','SUCCEEDED','FAILED']),createdAt:z.string().datetime(),updatedAt:z.string().datetime(),expiresAt:z.string().datetime(),expired:z.boolean()});
export type InspirationActivityItem=z.infer<typeof InspirationActivityItem>;
export const InspirationActivity=z.object({enabled:z.boolean(),items:z.array(InspirationActivityItem).max(20)});
export type InspirationActivity=z.infer<typeof InspirationActivity>;
