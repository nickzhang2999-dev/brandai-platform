import { prisma } from "@brandai/db";
import { requireAdmin } from "@/lib/admin";
import { sharedLibraryId, sharedLibrarySetupId } from "@/lib/inspiration/library";
import { inspirationEnabled, syncConfigured } from "@/lib/inspiration/config";
import { isLiveOwner, setupPublisherId } from "@/lib/inspiration/preview-libraries";
import { LibrarySetupForm } from "./LibrarySetupForm";
import { OmniCenterPanel } from "./OmniCenterPanel";

export const dynamic = "force-dynamic";
export const metadata = { title: "Omni 灵感中心 · 管理后台" };

export default async function AdminInspirationPage() {
  await requireAdmin();
  const libraryId = sharedLibrarySetupId();
  const activeLibraryId = sharedLibraryId();
  const [library, identity, workspaces] = await Promise.all([
    libraryId ? prisma.inspirationLibrary.findUnique({ where: { id: libraryId }, select: { kind: true, ownerId: true } }) : null,
    libraryId ? prisma.inspirationLibraryIdentity.findUnique({ where: { id: libraryId }, select: { ownerId: true } }) : null,
    prisma.brandWorkspace.findMany({ where: { owner: { isActive: true } }, select: { id: true, name: true, ownerId: true }, orderBy: [{ name: "asc" }, { id: "asc" }] }),
  ]);
  const conflict = Boolean(library && (library.kind !== "SHARED" || identity?.ownerId !== library.ownerId));
  const staging = setupPublisherId();
  const trial = staging && staging === libraryId && library && !conflict && isLiveOwner(library.ownerId)
    ? staging : undefined;
  return <div className="mx-auto max-w-5xl px-4 py-7 md:px-8 md:py-10">
    <h1 className="text-2xl font-semibold tracking-tight">Omni 灵感中心</h1>
    <p className="mb-6 mt-2 text-sm text-muted-foreground">管理公司灵感库的更新方式，以及 Sol 在设计时可以使用的资料。</p>
    <OmniCenterPanel setupLibraryId={trial}/>
    <h2 className="mt-10 text-lg font-semibold">公司共享灵感库</h2>
    <p className="mt-2 text-sm text-muted-foreground">同一公司内具有品牌访问权限的成员可引用共享案例。其他公司及未登录访客无法访问。</p>
    {staging && !library && !conflict && <p className="mt-2 text-sm text-accent-deep">完成初始化后刷新此页，即可选择「新库试接收」。原库仍供成员使用。</p>}
    <LibrarySetupForm libraryId={libraryId} activeLibraryId={activeLibraryId} enabled={inspirationEnabled()} configured={syncConfigured("SHARED", libraryId ?? undefined)}
      initialized={Boolean(library && !conflict)} conflict={conflict} boundOwnerId={identity?.ownerId ?? library?.ownerId ?? null} workspaces={workspaces} />
  </div>;
}
