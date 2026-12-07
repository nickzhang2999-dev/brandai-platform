import {ApiException,handleError,requireUser} from "@/lib/api";
import {SolMemoryProduct} from "@brandai/contracts";
import {designMemories} from "@/lib/sol-memory";
import {isWorkbenchSameOrigin} from "@/lib/workbench-origin";
import {readWorkbenchJson} from "@/lib/workbench-request";

type Context={params:Promise<{wsId:string;projectId:string}>};
async function memories(req:Request,context:Context){
  try{
    const {id}=await requireUser();
    if(req.headers.get("X-Novart-User")!==id)throw new ApiException(409,"账号已切换，请刷新。");
    if(req.method==="POST" && !isWorkbenchSameOrigin(req))throw new ApiException(403,"来源不匹配。");
    const {wsId,projectId}=await context.params;
    const params = new URL(req.url).searchParams;
    const assetId = params.get("assetId"), assetSha256 = params.get("assetSha256");
    const product = assetId === null && assetSha256 === null ? undefined : SolMemoryProduct.parse({ assetId, assetSha256 });
    return Response.json(await designMemories(wsId,projectId,id,req.method==="POST"?await readWorkbenchJson(req,4096):undefined,product),
      {headers:{"Cache-Control":"private, no-store"}});
  }catch(error){return handleError(error);}
}
export {memories as GET,memories as POST};
