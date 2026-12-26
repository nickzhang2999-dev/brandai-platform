import { redirect } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { InspirationChatReceipt } from "@brandai/contracts";
import { ApiException } from "@/lib/api";
import { studioSession } from "@/lib/studio-session";
import { requireWorkspaceRole } from "@/lib/workspace";
import InspirationClient from "./inspiration-client";
import InspirationBrandContext from "./inspiration-brand-context";

export const dynamic = "force-dynamic";
export const metadata = { title: "统一灵感库 · DeepFlare" };

/** A Studio destination, outside the retired BrandAI navigation shell. */
export default async function InspirationPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const query = new URLSearchParams();
  for (const key of ["workspaceId", "conversationId", "caseId", "libraryId", "revision", "imageId", "q", "kind", "industry", "medium", "task", "view"]) {
    const value = params[key];
    if (typeof value === "string") query.set(key, value);
  }
  // A server-side session expiry must preserve the pending request through
  // sign-in. Never attach it to a fallback workspace or a different brand.
  const pending = InspirationChatReceipt.shape.requestId.safeParse(params.questionRequest);
  if (query.get("workspaceId") && pending.success) query.set("questionRequest",pending.data);
  const callback = "/inspiration" + (query.size ? "?" + query : "");
  let returnUrl = "/studio";
  try {
    // Repeated explicit workspace parameters must never select a fallback brand.
    if (Array.isArray(params.workspaceId)) throw new ApiException(400, "品牌参数无效，请从工作台重新打开设计灵感。");
    if (Array.isArray(params.caseId)) throw new ApiException(400, "案例标识不能重复，请重新打开引用。");
    if (Array.isArray(params.libraryId)) throw new ApiException(400, "灵感库标识不能重复，请重新打开引用。");
    if (Array.isArray(params.revision)) throw new ApiException(400, "案例版本不能重复，请重新打开引用。");
    if (Array.isArray(params.imageId)) throw new ApiException(400, "图片标识不能重复，请重新打开引用。");
    const { user, workspaceId, session } = await studioSession(new Request("http://novart.internal" + callback));
    const { workspace, role } = await requireWorkspaceRole(workspaceId, user.id, "VIEWER");
    returnUrl = "/studio?" + new URLSearchParams({ workspaceId });
    return <main className="min-h-screen bg-background text-foreground" data-testid="studio-inspiration" data-workspace-id={workspaceId}>
      <header className="border-b border-border bg-card">
        <nav aria-label="设计灵感导航" className="mx-auto flex min-h-16 max-w-[1560px] items-center justify-between gap-3 px-4 sm:px-8 lg:px-12">
          <a aria-label="返回 DeepFlare 工作台" className="group inline-flex shrink-0 items-center gap-2 rounded-md py-2 font-semibold tracking-tight focus-visible:ring-2 focus-visible:ring-ring" href={returnUrl}>
            <ArrowLeft className="size-4 text-muted-foreground group-hover:text-primary" aria-hidden />
            <img src="/brand/deepflare-mark.svg" alt="" width={30} height={28} />
            DeepFlare
            <span className="ml-2 hidden border-l border-border pl-4 text-sm font-normal text-muted-foreground group-hover:text-accent-deep sm:inline">返回工作台</span>
          </a>
          <InspirationBrandContext workspaceId={workspaceId} workspaceName={workspace.name} workspaces={session.workspaces} query={query.toString()} />
        </nav>
      </header>
      <div className="mx-auto max-w-[1560px] px-4 pb-14 pt-6 sm:px-8 sm:pt-9 lg:px-12">
        <InspirationClient key={JSON.stringify([workspaceId,user.id])} wsId={workspaceId} workspaceName={workspace.name} userId={user.id} canEdit={role !== "VIEWER"} />
      </div>
    </main>;
  } catch (error) {
    if (error instanceof ApiException && error.status === 401) redirect("/login?callbackUrl=" + encodeURIComponent(callback));
    return <main className="flex min-h-screen flex-col items-center justify-center gap-4 bg-background p-8 text-foreground">
      <p role="alert" data-testid="studio-inspiration-access-error">{error instanceof ApiException ? error.message : "无法打开设计灵感，请从工作台重新选择品牌。"}</p>
      <a className="rounded-full bg-primary px-5 py-2 text-primary-foreground" href={returnUrl}>返回 DeepFlare 工作台</a>
    </main>;
  }
}
