import { InspirationBoardRevision, InspirationBoardUpdate, InspirationId } from '@brandai/contracts';
import { ApiException, handleError, ok } from '@/lib/api';
import { deleteBoard, requireBoardOwner, saveBoard } from '@/lib/inspiration/boards';
import { readWorkbenchJson } from '@/lib/workbench-request';

type Context = {params: Promise<{wsId: string; boardId: string}>};
const response = {headers: {'Cache-Control': 'private, no-store'}};

export async function PUT(req: Request, {params}: Context) {
  try {
    const {wsId, boardId} = await params;
    const owner = await requireBoardOwner(req, wsId);
    const {revision, ...input} = InspirationBoardUpdate.parse(await readWorkbenchJson(req, 24576));
    return ok({board: await saveBoard(owner, input, {id: InspirationId.parse(boardId), revision})}, response);
  } catch (e) { return handleError(e); }
}

export async function DELETE(req: Request, {params}: Context) {
  try {
    const {wsId, boardId} = await params;
    const owner = await requireBoardOwner(req, wsId);
    const values = new URL(req.url).searchParams.getAll('revision');
    if (values.length !== 1 || !/^[1-9]\d*$/.test(values[0]!)) throw new ApiException(422, '请选择有效的灵感板版本。');
    await deleteBoard(owner, InspirationId.parse(boardId), InspirationBoardRevision.parse(Number(values[0])));
    return ok({ok: true}, response);
  } catch (e) { return handleError(e); }
}
