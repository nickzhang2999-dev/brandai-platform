import { OmniSettings, type OmniPolicy } from "@brandai/contracts";
import { prisma, type Prisma } from "@brandai/db";
import { ApiException } from "./api-exception";

// This is a ceiling on existing deployment permissions, never a credential or
// a grant. Revision zero means the administrator has not changed the defaults.
const initialPolicy: OmniPolicy = {
  autoSync: true,
  intervalMinutes: 30,
  allowSearch: true,
  allowRead: true,
  allowPlan: true,
  allowImages: true,
  independentFallback: true,
};

type PolicyReader = Pick<Prisma.TransactionClient, "appSetting">;

export async function readOmniSettings(db: PolicyReader = prisma): Promise<OmniSettings> {
  const row = await db.appSetting.findUnique({
    where: { id: "singleton" },
    select: { omniPolicy: true },
  });
  if (!row || row.omniPolicy === null) return { revision: 0, policy: { ...initialPolicy } };
  const value = OmniSettings.safeParse(row.omniPolicy);
  if (!value.success || value.data.revision === 0) {
    throw new ApiException(503, "Omni 设置无法核实，请联系管理员检查配置。");
  }
  return value.data;
}

export async function readOmniPolicy(db: PolicyReader = prisma): Promise<OmniPolicy> {
  return (await readOmniSettings(db)).policy;
}

export const imageResearchDisabled = "管理员已关闭原图研究，请取消选图后按案例提问。";

export async function requireOmniImages(db: PolicyReader = prisma) {
  if (!(await readOmniPolicy(db)).allowImages) throw new ApiException(403, imageResearchDisabled);
}

/** Serialize even the very first save, before there is an AppSetting row to lock. */
export async function saveOmniSettings(userId: string, input: OmniSettings) {
  const { revision, policy } = OmniSettings.parse(input);
  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('app-settings:omni'))`;
    const current = await readOmniSettings(tx);
    if (current.revision !== revision) {
      throw new ApiException(409, "Omni 设置已更新，请刷新后重新确认。");
    }
    const next = OmniSettings.parse({ revision: revision + 1, policy });
    const changes = { omniPolicy: next, updatedById: userId };
    await tx.appSetting.upsert({
      where: { id: "singleton" },
      create: { id: "singleton", ...changes },
      update: changes,
      select: { id: true },
    });
    return next;
  });
}
