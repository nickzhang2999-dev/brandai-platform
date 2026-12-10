import {ApiException,handleError,requireUser} from "@/lib/api";
import {SolCaseResearchCommand} from "@brandai/contracts";
import {latestResearch,requestResearch} from "@/lib/sol-case-research";
import {isWorkbenchSameOrigin} from "@/lib/workbench-origin";
import {readWorkbenchJson} from "@/lib/workbench-request";

type Context={params:Promise<{wsId:string;projectId:string}>};
async function research(req:Request,context:Context){
  try{
    const {id:authorId}=await requireUser();
    if(req.headers.get("X-Novart-User")!==authorId)throw new ApiException(409,"账号已切换，请刷新。");
    const {wsId:workspaceId,projectId}=await context.params;
    const scope={workspaceId,projectId,authorId};
    const headers={"Cache-Control":"private, no-store"};
    if(req.method==="POST"){
      if(!isWorkbenchSameOrigin(req))throw new ApiException(403,"来源不匹配。");
      const command=SolCaseResearchCommand.parse(await readWorkbenchJson(req,4096));
      await requestResearch(scope,command);
      return Response.json({accepted:true},{status:202,headers});
    }
    return Response.json(await latestResearch(scope),{headers});
  }catch(error){return handleError(error);}
}
export {research as GET,research as POST};
