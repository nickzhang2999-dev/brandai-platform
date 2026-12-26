import { prisma } from '@brandai/db';
import { InspirationChatInput, InspirationChatReceipt } from '@brandai/contracts';
import { resolveLibrary } from '@/lib/inspiration/library';
import { ApiException, handleError, ok, parse } from '@/lib/api';
import { requireInspirationUser } from '@/lib/inspiration/request-user';
import { requireWorkspaceRole } from '@/lib/workspace';
import { createChat, getChat, requireEnabled } from '@/lib/inspiration/service';
export async function POST(req:Request,{params}:{params:Promise<{wsId:string}>}) {
  try {const user=await requireInspirationUser(req,'write'),{wsId}=await params;await requireWorkspaceRole(wsId,user.id,'EDITOR');requireEnabled();const input=parse(InspirationChatInput,await req.json());
    const row=await createChat(wsId,user.id,input);
    return ok({id:row.id,requestId:row.requestId,conversationId:row.conversationId,status:row.status},{status:202});
  }catch(e){return handleError(e);}
}
export async function GET(req:Request,{params}:{params:Promise<{wsId:string}>}) {
  try {
    const user=await requireInspirationUser(req,'read'),{wsId}=await params;
    await requireWorkspaceRole(wsId,user.id,'VIEWER');
    requireEnabled();
    const query = new URL(req.url).searchParams;
    if (query.has('requestId')) {
      // Never use the latest question to acknowledge a post. A read must
      // neither create a job nor touch its status, answer or billing state.
      const key = InspirationChatInput.shape.requestId.safeParse(query.get('requestId'));
      if (query.size !== 1 || !key.success) throw new ApiException(400,'提问编号无效。');
      const row = await prisma.inspirationChat.findUnique({
        where: {workspaceId_userId_requestId:{workspaceId:wsId,userId:user.id,requestId:key.data}},
        select: {id:true,conversationId:true,libraryId:true,requestId:true},
      });
      if (!row) throw new ApiException(404,'尚未查到这次提问。');
      await resolveLibrary(wsId,row.libraryId);
      const {id,conversationId,requestId} = row;
      return ok(InspirationChatReceipt.parse({id,conversationId,requestId}),{headers:{'Cache-Control':'no-store'}});
    }
    const conversationId=query.get('conversationId');
    if(!conversationId)throw new ApiException(400,'缺少对话标识。');const rows=await prisma.inspirationChat.findMany({where:{workspaceId:wsId,userId:user.id,conversationId},orderBy:{createdAt:'desc'},take:100});
    return ok({items:await Promise.all(rows.reverse().map(r=>getChat(wsId,user.id,r.id)))},{headers:{'Cache-Control':'no-store'}});
  }catch(e){return handleError(e);}
}
