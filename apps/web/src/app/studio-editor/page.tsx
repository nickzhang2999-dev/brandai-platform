import { redirect } from "next/navigation";
import { prisma } from "@brandai/db";
import { ApiException } from "@/lib/api";
import { EditorDocumentError } from "@/lib/editor-document-codec";
import { readEditorDocument } from "@/lib/editor-documents";
import { studioImageNotice } from "@/lib/studio-generation-policy";
import { studioSession } from "@/lib/studio-session";
import { studioTaskIntent } from "@/lib/studio-task-intent";
import { OwnedEditorClient } from "@/components/owned-canvas/OwnedEditorClient";
import { isDeepFlareV2Enabled } from "@/lib/deepflare-v2/feature";
import { solDeskOnOpen } from "@/lib/sol-desk-resume";

export const dynamic = "force-dynamic";

/** The same permission checks protect direct visits and the reviewed shell's iframe. */
export default async function OwnedEditorPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const query = new URLSearchParams();
  for (const name of ["workspaceId", "projectId", "surface", "writingTaskId"]) {
    if (typeof params[name] === "string") query.set(name, params[name]);
  }
  if (typeof params.inspiration === "string" && /^[0-9a-f-]{36}$/.test(params.inspiration))
    query.set("inspiration", params.inspiration);
  for (const name of ["taskId", "requestId", "layerRequestId"]) {
    const value = params[name];
    for (const id of typeof value === "string" ? [value] : value ?? []) query.append(name, id);
  }
  const callback = "/studio-editor?" + query.toString();
  try {
    const { user, workspaceId } = await studioSession(new Request("http://novart.internal" + callback));
    const projectId = query.get("projectId") ?? "";
    const document = await readEditorDocument(workspaceId, projectId, user.id);
    const initialTask = studioTaskIntent(query);
    const project = await prisma.project.findFirst({ where: { id: projectId, workspaceId }, select: { name: true } });
    const previousWriting = !initialTask && !query.has("inspiration") && !["canvas", "writing"].includes(query.get("surface") ?? "")
      ? await prisma.studioWritingDocument.findUnique({ where: { workspaceId_projectId_userId: { workspaceId, projectId, userId: user.id } }, select: { id: true } }) : null;
    const initialSurface = !initialTask && (query.get("surface") === "writing" || previousWriting) ? "writing" : "canvas";
    // Explicit entry points own navigation. An unavailable history hint must
    // not prevent the authorized editor and its normal read paths from opening.
    const [imageNotice, initialDesk] = await Promise.all([
      studioImageNotice(),
      !initialTask && initialSurface === "canvas" && !query.has("inspiration")
        ? solDeskOnOpen(document, user.id).catch(() => undefined) : undefined,
    ]);
    return <OwnedEditorClient key={JSON.stringify([workspaceId,projectId,user.id])} solBriefEnabled={isDeepFlareV2Enabled(workspaceId)} workspaceId={workspaceId} projectId={projectId} userId={user.id}
      inspirationId={!initialTask ? query.get("inspiration") ?? undefined : undefined} initialDesk={initialDesk}
      imageNotice={imageNotice} readOnly={document.readOnly} projectName={project?.name ?? "项目画布"} initialTask={initialTask} initialSurface={initialSurface} writingTaskId={query.get("writingTaskId") ?? undefined} />;
  } catch (error) {
    if (error instanceof ApiException || error instanceof EditorDocumentError) {
      if (error.status === 401) redirect("/login?callbackUrl=" + encodeURIComponent(callback));
      return <main className="flex min-h-screen flex-col items-center justify-center gap-4 bg-background p-8 text-foreground">
        <p role="alert" data-testid="owned-editor-access-error">{error.message}</p>
        <a className="rounded-full bg-primary px-5 py-2 text-primary-foreground" href={"/studio?" + new URLSearchParams(query.has("workspaceId") ? { workspaceId: query.get("workspaceId")! } : {}) + "#/projects"} target="_top">返回项目库</a>
      </main>;
    }
    throw error;
  }
}
