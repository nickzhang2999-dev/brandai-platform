import type { EditorDocumentView } from "@brandai/contracts";
import { prisma } from "@brandai/db";
import type { DeskMode } from "../components/owned-canvas/sol-desk-draft";
import { isDeepFlareV2Enabled } from "./deepflare-v2/feature";
import { pilotAccount } from "./sol-pilot-binding";

// Call only after readEditorDocument has checked membership and project ownership.
// Return a navigation hint, never a task ID, message, selection or authorization.
export async function solDeskOnOpen({ workspaceId, projectId }: EditorDocumentView, userId: string) {
  if (!isDeepFlareV2Enabled(workspaceId)) return;
  const canvasAccess = pilotAccount(workspaceId, userId);
  // One snapshot of the cards the panels can actually open. A conversation's
  // intake can stay RUNNING forever after dispatch. Its generation then owns
  // the live status. Match the editor's first page of messages and tasks so
  // a later completed request cannot obscure work still in progress. Prisma
  // stores the deadlines as UTC timestamps without a time zone.
  const [hint] = await prisma.$queryRaw<{ mode: DeskMode | "tasks" }[]>`
    WITH latest AS (
      (SELECT 'objects' AS mode, "createdAt", id,
         status IN ('PENDING','RUNNING') AND "expiresAt">(CURRENT_TIMESTAMP AT TIME ZONE 'UTC') AS active
       FROM "AsyncTask"
       WHERE ${canvasAccess} AND kind='SOL_CANVAS_OBJECTS_V1'
         AND "workspaceId"=${workspaceId} AND "refId"=${projectId} AND "inputJson"->>'userId'=${userId}
       ORDER BY "createdAt" DESC, id DESC LIMIT 1)
      UNION ALL
      (SELECT CASE WHEN "inputJson"#>>'{input,conversation,access}'='review' THEN 'discuss'
              ELSE 'plan' END AS mode,
         "createdAt", id, status IN ('PENDING','RUNNING') AND "expiresAt">(CURRENT_TIMESTAMP AT TIME ZONE 'UTC') AS active
       FROM "AsyncTask"
       WHERE "workspaceId"=${workspaceId} AND "refId"=${projectId} AND "inputJson"->>'userId'=${userId}
         AND kind='SOL_POSTER_BRIEF_V1'
       ORDER BY "createdAt" DESC, id DESC LIMIT 20)
      UNION ALL
      (SELECT 'image', m."createdAt", m.id,
         m."generationRequestId" IS NULL AND m.status IN ('PENDING','RUNNING') AND m."expiresAt">(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')
       FROM "StudioConversationMessage" m JOIN "StudioConversation" c ON c.id=m."conversationId"
       WHERE c."workspaceId"=${workspaceId} AND c."projectId"=${projectId} AND c."userId"=${userId}
       ORDER BY m."createdAt" DESC, m.id DESC LIMIT 20)
      UNION ALL
      (SELECT 'generation', g."createdAt", g.id, g.status IN ('PENDING','RUNNING') AND g."expiresAt">(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')
       FROM "StudioGenerationRequest" g
       WHERE g."workspaceId"=${workspaceId} AND g."projectId"=${projectId} AND g."userId"=${userId}
       ORDER BY g."createdAt" DESC, g.id DESC LIMIT 50)
    ), selected AS (
      SELECT mode, id FROM latest ORDER BY (active IS TRUE) DESC, "createdAt" DESC, id DESC LIMIT 1
    )
    -- Resolve only the chosen generation. Job data may contain a large mask.
    SELECT CASE WHEN s.mode <> 'generation' THEN s.mode
                WHEN g."jobData"->>'solKnowledgeBriefId' IS NOT NULL THEN 'plan'
                WHEN EXISTS (SELECT 1 FROM "StudioConversationMessage" m
                  JOIN "StudioConversation" c ON c.id=m."conversationId"
                  WHERE m."generationRequestId"=g.id AND c."workspaceId"=g."workspaceId"
                    AND c."projectId"=g."projectId" AND c."userId"=g."userId") THEN 'image'
                ELSE 'tasks' END AS mode
    FROM selected s LEFT JOIN "StudioGenerationRequest" g ON s.mode='generation' AND s.id=g.id
      AND g."workspaceId"=${workspaceId} AND g."projectId"=${projectId} AND g."userId"=${userId}`;
  return hint?.mode;
}
