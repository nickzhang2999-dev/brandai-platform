import { prisma, type Prisma } from '@brandai/db';
import {
  InspirationBoardInput, InspirationBoardReferences, InspirationId,
  type InspirationBoard, type InspirationBoardReference, type InspirationCaseCard,
} from '@brandai/contracts';
import { ApiException } from '../api';
import { requireWorkspaceRole } from '../workspace';
import { isWorkbenchSameOrigin } from '../workbench-origin';
import { currentCases, requireEnabled } from './service';
import { requireInspirationUser } from './request-user';
import { lockLibrary } from './replica';

type Owner = { workspaceId: string; userId: string };
type Stored = { id: string; name: string; projectId: string|null; revision: number; items: unknown };

export async function requireBoardOwner(req: Request, workspaceId: string): Promise<Owner> {
  if (!isWorkbenchSameOrigin(req)) throw new ApiException(403, '请从工作台打开灵感板。');
  const user = await requireInspirationUser(req, 'write');
  await requireWorkspaceRole(workspaceId, user.id, 'VIEWER');
  requireEnabled();
  return { workspaceId, userId: user.id };
}

export async function requireBoardProject(workspaceId: string, projectId: string|null, db: Prisma.TransactionClient = prisma) {
  if (projectId === null) return;
  const project = await db.project.findFirst({
    where: { workspaceId, id: InspirationId.parse(projectId), archivedAt: null }, select: {id: true},
  });
  if (!project) throw new ApiException(404, '项目不可用，请重新选择。');
}

const key = (ref: {libraryId?: string; caseId: string}) => JSON.stringify([ref.libraryId, ref.caseId]);

// Batch by library so list reads are independent of gallery paging. The caller
// verifies the current user and workspace; the library resolver verifies ownership.
async function loadReferences(workspaceId: string, items: InspirationBoardReference[], forList: boolean, db?: Prisma.TransactionClient) {
  const groups = new Map<string, Set<string>>();
  for (const {libraryId, caseId} of items) {
    if (!groups.has(libraryId)) groups.set(libraryId, new Set());
    groups.get(libraryId)!.add(caseId);
  }
  const cards = new Map<string, InspirationCaseCard>();
  for (const [id, ids] of groups) {
    try {
      const { cases } = await currentCases(workspaceId, id, [...ids], undefined, db);
      for (const card of cases) if (card.analysisAllowed && card.libraryId === id) cards.set(key(card), card);
    } catch (e) {
      // Users must still be able to delete personal notes after losing a library.
      if (!(forList && e instanceof ApiException && [403, 404, 409, 503].includes(e.status))) throw e;
    }
  }
  return (ref: InspirationBoardReference) => {
    const card = cards.get(key(ref));
    if (!card || card.revision !== ref.revision ||
        (ref.imageId && !card.images.some(i => i.imageId === ref.imageId))) return null;
    return card;
  };
}

// Call at every use, including in the worker. A persisted board grants no access.
export async function resolveBoardReferences(workspaceId: string, items: InspirationBoardReference[], db?: Prisma.TransactionClient): Promise<InspirationCaseCard[]> {
  requireEnabled();
  const checked = InspirationBoardReferences.parse(items);
  const lookup = await loadReferences(workspaceId, checked, false, db);
  return checked.map(ref => {
    const card = lookup(ref);
    if (!card) throw new ApiException(409, '参考案例或图片已更新、撤回或不允许分析，请重新选择。');
    return card;
  });
}

function projectBoard(row: Stored, items: InspirationBoard['items']): InspirationBoard {
  // Thumbnails and titles suffice here. Detailed claims and source addresses
  // are fetched only when a case is opened or an authorized turn needs them.
  return {id: row.id, name: row.name, projectId: row.projectId, revision: row.revision,
    items: items.map(({card, ...ref}) => ({...ref, card: card && {
      libraryId: card.libraryId, caseId: card.caseId, revision: card.revision, title: card.title,
      analysisAllowed: card.analysisAllowed, images: card.images,
    }}))};
}

export async function lockBoardLibraries(tx: Prisma.TransactionClient, refs: InspirationBoardReference[]) {
  for (const id of [...new Set(refs.map(ref => ref.libraryId))].sort()) await lockLibrary(tx, id);
}

export async function listBoards(owner: Owner) {
  const rows = await prisma.inspirationBoard.findMany({where: owner, orderBy: [{updatedAt: 'desc'}, {id: 'asc'}]});
  const items = rows.map(row => InspirationBoardReferences.parse(row.items));
  const lookup = await loadReferences(owner.workspaceId, items.flat(), true);
  return rows.map((row, i) => projectBoard(row, items[i]!.map(ref => ({...ref, card: lookup(ref)}))));
}

function changed(): never {
  throw new ApiException(409, '灵感板已在别处更新或删除，请刷新后再操作。');
}

export async function saveBoard(owner: Owner, data: InspirationBoardInput, edit?: {id: string; revision: number}) {
  const input = InspirationBoardInput.parse(data);
  return prisma.$transaction(async tx => {
    await requireBoardProject(owner.workspaceId, input.projectId, tx);
    await lockBoardLibraries(tx, input.items);
    const cards = await resolveBoardReferences(owner.workspaceId, input.items, tx);
    // Compare and advance in one statement. Never find-then-write by a bare ID.
    const row = edit
      ? (await tx.inspirationBoard.updateManyAndReturn({
          where: {...owner, id: edit.id, revision: edit.revision},
          data: {...input, revision: {increment: 1}},
        }))[0]
      : await tx.inspirationBoard.create({data: {...owner, ...input}});
    if (!row) changed();
    return projectBoard(row, input.items.map((ref, i) => ({...ref, card: cards[i]!})));
  });
}

export async function deleteBoard(owner: Owner, id: string, revision: number) {
  const { count } = await prisma.inspirationBoard.deleteMany({where: {...owner, id, revision}});
  if (count !== 1) changed();
}
