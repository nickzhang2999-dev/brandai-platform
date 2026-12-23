import { InspirationLibraryCreateInput, InspirationLibraryCreateResult } from '@brandai/contracts';
import { requireAdmin } from '@/lib/admin';
import { handleError, ok, parse } from '@/lib/api';
import { initializeSharedLibrary } from '@/lib/inspiration/library-setup';
import { LIVE_LIBRARY } from '@/lib/inspiration/preview-libraries';
import { requireWorkspaceRole } from '@/lib/workspace';
import { ApiException } from '@/lib/api-exception';

export async function POST(request:Request) {
  try {
    const admin=await requireAdmin();const input=parse(InspirationLibraryCreateInput,await request.json());
    if (input.libraryId === LIVE_LIBRARY) {
      if (!input.workspaceId) throw new ApiException(403, '请先核对当前公司归属。');
      await requireWorkspaceRole(input.workspaceId,admin.id,'VIEWER');
    }
    const result=await initializeSharedLibrary(input);
    return ok(InspirationLibraryCreateResult.parse(result),{status:result.created?201:200});
  }catch(error){return handleError(error);}
}
