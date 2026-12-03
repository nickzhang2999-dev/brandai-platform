import { createHash } from "node:crypto";
import { prisma, type Prisma } from "@brandai/db";
import { SolMemoryCommand, SolMemoryEntry, SolMemorySearch, type BrandRule } from "@brandai/contracts";
import { ApiException } from "./api";
import { isDeepFlareV2Enabled } from "./deepflare-v2/feature";
import { getConfirmedRules } from "./rules";
import { rankDesignMemories, type SolMemoryConstraints } from "./sol-memory-recall";
import { requireArtifactWrite } from "./studio-generation-artifacts";
import { requireStudioMaterialProject } from "./studio-materials";

type MemoryDb = Pick<Prisma.TransactionClient, "solDesignMemory">;

function visible(workspaceId: string, projectId: string, userId: string) {
  return {
    workspaceId, withdrawnAt: null,
    OR: [{ projectId }, { projectId: null, authorId: userId }],
    // Recheck membership in the read that releases note text, even if it changed since the route guard.
    workspace: {
      OR: [{ ownerId: userId }, { memberships: { some: { userId, role: { in: ["OWNER", "EDITOR", "REVIEWER", "VIEWER"] } } } }],
      projects: { some: { id: projectId } },
    },
  } satisfies Prisma.SolDesignMemoryWhereInput;
}

async function requireMemoryProject(workspaceId: string, projectId: string, userId: string, write = false) {
  if (!isDeepFlareV2Enabled(workspaceId)) throw new ApiException(404, "当前品牌尚未开放 Sol。");
  await requireStudioMaterialProject(workspaceId, userId, projectId, write);
}

const memoryFields = {
  id: true, revision: true, previousId: true, projectId: true, authorId: true, category: true, note: true, createdAt: true,
} satisfies Prisma.SolDesignMemorySelect;

async function currentMemories(db: MemoryDb, workspaceId: string, projectId: string, userId: string) {
  const rows = await db.solDesignMemory.findMany({
    where: visible(workspaceId, projectId, userId), select: memoryFields,
    orderBy: [{ createdAt: "desc" }, { id: "asc" }], take: 64,
  });
  return rows.map(row => {
    const mine = row.authorId === userId;
    const scope = row.projectId ? "项目经验" : "个人偏好";
    return SolMemoryEntry.parse({
      id: row.id, version: row.revision, previousId: row.previousId, scope, mine, category: row.category, note: row.note,
      confirmedAt: row.createdAt.toISOString(),
      source: row.projectId ? (mine ? "你在本项目确认" : "成员在本项目确认") : "你在当前品牌确认的个人偏好",
    });
  });
}

function applicableRules(rules: BrandRule[]) {
  return rules.filter(rule => rule.strength === "STRONG" || rule.strength === "FORBIDDEN");
}

function memorySetVersion(rows: Array<{ id: string; version: number }>, rules: BrandRule[]) {
  const references = rows.map(row => row.id + "/" + row.version);
  // An active rule can invalidate a previously usable memory without changing its own row.
  if (rows.length) references.push(...applicableRules(rules).map(rule => "rule/" + rule.id + "/" + rule.updatedAt));
  references.sort();
  return createHash("sha256").update(JSON.stringify(references)).digest("hex");
}

type MemoryVersionRow = {id:string;version:number;createdAt:Date};

function historicalVersions(rows:MemoryVersionRow[],rules:BrandRule[]) {
  // The saved digest was taken when the Worker read memory, after the brief was created.
  // Build candidates using only notes still visible, without guessing an exact read time.
  const versions=new Set<string>(), earlier:MemoryVersionRow[]=[];
  for(let end=rows.length;end>0;){
    let start=end-1;
    const time=rows[start]!.createdAt.getTime();
    while(start>0 && rows[start-1]!.createdAt.getTime()===time) start--;
    const group=rows.slice(start,end);
    // A single later confirmation can tie an older note at the database's timestamp precision.
    if(group.length>1){
      for(const added of group){
        versions.add(memorySetVersion([...earlier,...group.filter(row=>row.id!==added.id)],rules));
      }
    }
    earlier.push(...group);
    versions.add(memorySetVersion(earlier,rules));
    end=start;
  }
  return versions;
}

export async function readDesignMemoryScope(db: Prisma.TransactionClient, workspaceId: string, projectId: string, userId: string) {
  const rules = await getConfirmedRules(workspaceId, { respectKitAvailability: true, client: db });
  const rows = await db.solDesignMemory.findMany({
    where: visible(workspaceId, projectId, userId), select: { id: true, revision: true, createdAt: true },
    orderBy: [{ createdAt: "desc" }, { id: "asc" }], take: 64,
  });
  const entries = rows.map(row => ({ ...row, version: row.revision }));
  let priorVersions:Set<string>|undefined;
  return {
    version: memorySetVersion(entries,rules),
    rules,
    matchesEarlierVersion(version:string,sameBrandRules:boolean) {
      // Legacy empty sets did not include rule versions. Require the task's frozen rule digest instead.
      if(version===memorySetVersion([],[])) return sameBrandRules;
      priorVersions??=historicalVersions(entries,rules);
      return priorVersions.has(version);
    },
  };
}

/** A changed set cannot be replayed in a model session or reused to dispatch work. */
export async function designMemoryScopeVersion(db: Prisma.TransactionClient, workspaceId: string, projectId: string, userId: string) {
  return (await readDesignMemoryScope(db, workspaceId, projectId, userId)).version;
}

/** A changed memory set invalidates the advice preserved in a prior model transcript. */
export async function requireBriefMemoryScope(db:Prisma.TransactionClient,workspaceId:string,projectId:string,userId:string,raw:unknown){
  const stamp=(raw && typeof raw==="object" && "memoryScopeVersion" in raw) ? raw.memoryScopeVersion : undefined;
  if(stamp!==undefined && stamp!==await designMemoryScopeVersion(db,workspaceId,projectId,userId))
    throw new ApiException(409,"这份方案引用的设计经验已变更，请使用最新资料重新提出需求。");
}

/** Only the server supplies scope, current requirements, and execution policy; the agent supplies search terms. */
export async function searchConfirmedDesignMemories(workspaceId: string, projectId: string, userId: string,
  raw: unknown, constraints: SolMemoryConstraints = {}) {
  await requireMemoryProject(workspaceId, projectId, userId);
  const { query, category } = SolMemorySearch.parse(raw);
  const rules = await getConfirmedRules(workspaceId, { respectKitAvailability: true });
  const rows = await currentMemories(prisma, workspaceId, projectId, userId);
  const scopeVersion = memorySetVersion(rows, rules);
  if (constraints.expectedScopeVersion && constraints.expectedScopeVersion !== scopeVersion)
    throw new ApiException(409, "设计经验已修订或撤回，请用当前经验继续。");
  const hard = applicableRules(rules)
    .map(rule => ({ summary: rule.summary, forbidden: rule.strength === "FORBIDDEN" }));
  for (const text of constraints.brandRules ?? []) {
    if (!rules.some(rule => rule.summary === text)) hard.push({ summary: text, forbidden: false });
  }
  return {
    ...rankDesignMemories(rows, query, category, hard, constraints.userRequest), scopeVersion,
    authority: "已确认的设计经验只作为软参考。以当前需求和品牌硬规则为准。说明采用了哪一条及其来源。",
  };
}

export async function designMemories(workspaceId: string, projectId: string, userId: string, raw?: unknown) {
  await requireMemoryProject(workspaceId, projectId, userId, raw !== undefined);
  if (raw === undefined) return currentMemories(prisma, workspaceId, projectId, userId);
  const input = SolMemoryCommand.parse(raw);
  await prisma.$transaction(async tx => {
    await requireArtifactWrite(tx, workspaceId, projectId, userId);
    // Personal memories span projects. Serializing only the project row permits concurrent over-capacity writes.
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(20261202, hashtext(${workspaceId}))::text`;
    const owned = { workspaceId, authorId: userId, OR: [{ projectId }, { projectId: null }] };
    if (input.action === "withdraw") {
      const entry = await tx.solDesignMemory.findFirst({ where: { ...owned, id: input.id } });
      if (!entry) throw new ApiException(404, "这条经验不可用。");
      if (!entry.withdrawnAt)
        await tx.solDesignMemory.update({ where: { id: entry.id }, data: { withdrawnAt: new Date(), note: "" } });
      return;
    }
    const id = createHash("sha256").update(JSON.stringify([workspaceId, projectId, userId, input.mutationId])).digest("hex");
    const previous = input.action === "revise"
      ? await tx.solDesignMemory.findFirst({ where: { ...owned, id: input.id } })
      : null;
    if (input.action === "revise" && !previous) throw new ApiException(404, "这条经验不可用。");
    const scopeProject = input.action === "confirm" ? (input.scope === "project" ? projectId : null) : previous!.projectId;
    const version = input.action === "revise" ? input.expectedVersion + 1 : 1;
    const replay = await tx.solDesignMemory.findUnique({ where: { id } });
    if (replay) {
      if (replay.withdrawnAt || replay.note !== input.note || replay.category !== input.category ||
        replay.projectId !== scopeProject || replay.revision !== version || replay.previousId !== (previous?.id ?? null))
        throw new ApiException(409, "这次确认已处理，请刷新后核对。");
      return;
    }
    if (previous && input.action === "revise") {
      if (previous.withdrawnAt || previous.revision !== input.expectedVersion)
        throw new ApiException(409, "这版经验已修订或撤回，请刷新后核对。");
      await tx.solDesignMemory.update({ where: { id: previous.id }, data: { withdrawnAt: new Date(), note: "" } });
    } else {
      const inScope = { workspaceId, projectId: scopeProject, withdrawnAt: null, ...(!scopeProject && { authorId: userId }) };
      if (await tx.solDesignMemory.count({ where: inScope }) >= 32)
        throw new ApiException(409, "该范围已保存 32 条经验，请先撤回过期内容。");
    }
    await tx.solDesignMemory.create({
      data: { id, workspaceId, authorId: userId, projectId: scopeProject, category: input.category, note: input.note,
        revision: version, previousId: previous?.id },
    });
  });
  return currentMemories(prisma, workspaceId, projectId, userId);
}
