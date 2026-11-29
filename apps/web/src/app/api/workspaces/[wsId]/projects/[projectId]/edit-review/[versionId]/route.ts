import { ApiException, requireUser } from "@/lib/api";
import { studioEditReview } from "@/lib/studio-edit-review";
import { isWorkbenchSameOrigin } from "@/lib/workbench-origin";
import { readWorkbenchJson } from "@/lib/workbench-request";
import { ZodError } from "zod";

type Context = { params: Promise<{ wsId: string; projectId: string; versionId: string }> };
export const dynamic = "force-dynamic";
const json = (value: unknown, status = 200) => Response.json(value, { status, headers: { "Cache-Control": "no-store" } });
async function handle(req: Request, context: Context) {
  try {
    const user = await requireUser();
    const { wsId, projectId, versionId } = await context.params;
    const expected = req.headers.get("X-Novart-User");
    if (expected && expected !== user.id) throw new ApiException(409, "账号已切换，请重新打开项目。");
    if (req.method === "PUT" && !isWorkbenchSameOrigin(req)) throw new ApiException(403, "请求来源不一致。");
    const body = req.method === "PUT" ? await readWorkbenchJson(req, 4096) : undefined;
    return json(await studioEditReview(wsId, projectId, user.id, versionId, body));
  } catch (e) {
    if (e instanceof ApiException) return json({ error: e.message }, e.status);
    if (e instanceof ZodError) return json({ error: "核对记录格式无效。" }, 422);
    return json({ error: "核对状态暂时无法确认，请重新读取。" }, 503);
  }
}
export const GET = handle;
export const PUT = handle;
