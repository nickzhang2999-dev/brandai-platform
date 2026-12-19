import { ApiException, handleError, ok } from '@/lib/api';
import { requireBoardOwner } from '@/lib/inspiration/boards';
import { readFacets } from '@/lib/inspiration/facets';
import { requestedLibraryId } from '@/lib/inspiration/library-query';

export async function GET(req: Request, {params}: {params: Promise<{wsId: string}>}) {
  try {
    const owner = await requireBoardOwner(req, (await params).wsId);
    const projects = new URL(req.url).searchParams.getAll('projectId');
    if (projects.length > 1) throw new ApiException(422, '请只选择一个项目。');
    const result = await readFacets(owner, projects[0] ?? null, requestedLibraryId(req));
    return ok(result, {headers: {'Cache-Control': 'private, no-store'}});
  } catch (e) { return handleError(e); }
}
