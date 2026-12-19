import { InspirationBoardInput } from '@brandai/contracts';
import { handleError, ok } from '@/lib/api';
import { listBoards, requireBoardOwner, saveBoard } from '@/lib/inspiration/boards';
import { readWorkbenchJson } from '@/lib/workbench-request';

type Context = {params: Promise<{wsId: string}>};
const response = {headers: {'Cache-Control': 'private, no-store'}};

export async function GET(req: Request, {params}: Context) {
  try {
    const owner = await requireBoardOwner(req, (await params).wsId);
    return ok({items: await listBoards(owner)}, response);
  } catch (e) { return handleError(e); }
}

export async function POST(req: Request, {params}: Context) {
  try {
    const owner = await requireBoardOwner(req, (await params).wsId);
    const input = InspirationBoardInput.parse(await readWorkbenchJson(req, 24576));
    return ok({board: await saveBoard(owner, input)}, {...response, status: 201});
  } catch (e) { return handleError(e); }
}
