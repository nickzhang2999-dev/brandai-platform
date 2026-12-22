import { ApiException, handleError, ok, requireUser } from '@/lib/api';
import { requireWorkspaceRole } from '@/lib/workspace';
import { getCase, requireEnabled } from '@/lib/inspiration/service';
import { requestedLibraryId } from '@/lib/inspiration/library-query';
import { readOmniPolicy } from '@/lib/omni-policy';
export async function GET(req:Request,{params}:{params:Promise<{wsId:string;caseId:string}>}) {
  try {
    const user=await requireUser(),{wsId,caseId}=await params;
    await requireWorkspaceRole(wsId,user.id,'VIEWER');
    requireEnabled();
    const values=new URL(req.url).searchParams.getAll('revision');
    const revision=values.length?Number(values[0]):undefined;
    if(revision!==undefined && (values.length!==1 || !/^[1-9]\d*$/.test(values[0]!) || !Number.isSafeInteger(revision)))
      throw new ApiException(400,'案例版本无效，请重新打开引用。');
    const {case:card}=await getCase(wsId,caseId,revision,requestedLibraryId(req));
    // Keep authorized browsing available if the separate research policy fails closed.
    const imageResearchAllowed = card.analysisAllowed && await readOmniPolicy().then(p=>p.allowImages,()=>false);
    return ok({...card,imageResearchAllowed},{headers:{'Cache-Control':'no-store'}});
  }catch(e){return handleError(e);}
}
