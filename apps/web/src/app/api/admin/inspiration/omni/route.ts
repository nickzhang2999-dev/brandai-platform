import { OmniCenterAccepted, OmniCenterAction, OmniSettings } from "@brandai/contracts";
import { requireAdmin } from "@/lib/admin";
import { ApiException, handleError, ok, parse } from "@/lib/api";
import { getOmniCenter } from "@/lib/inspiration/omni-center";
import { queueOmniAction } from "@/lib/inspiration/omni-admin-actions";
import { readReceiptJson } from "@/lib/inspiration/receipt-auth";
import { saveOmniSettings } from "@/lib/omni-policy";
import { setupPublisherId } from "@/lib/inspiration/preview-libraries";

const headers = { "Cache-Control": "private, no-store" };

function readInput(request: Request) {
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin") throw new ApiException(403, "请从管理后台发起此次操作。");
  if (request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
    throw new ApiException(415, "请使用 JSON 请求。");
  }
  return readReceiptJson(request);
}

function setupTarget(request: Request) {
  const params = new URL(request.url).searchParams;
  if (!params.size) return false;
  if (params.size !== 1 || params.get("target") !== "setup" || !setupPublisherId())
    throw new ApiException(409, "新库试接收范围已变化，请刷新后核对。");
  return true;
}

export async function GET(request: Request) {
  try {
    const user = await requireAdmin();
    return ok(await getOmniCenter(user.id, undefined, setupTarget(request)), { headers });
  } catch (error) { return handleError(error); }
}

export async function PUT(request: Request) {
  try {
    const user = await requireAdmin();
    const input = parse(OmniSettings, await readInput(request));
    const setup = setupTarget(request);
    const saved = await saveOmniSettings(user.id, input, undefined, setup);
    return ok(await getOmniCenter(user.id, saved, setup), { headers });
  } catch (error) { return handleError(error); }
}

export async function POST(request: Request) {
  try {
    const user = await requireAdmin();
    const { action, revision } = parse(OmniCenterAction, await readInput(request));
    const task = setupTarget(request) ? await queueOmniAction(user.id, action, revision, true)
      : await queueOmniAction(user.id, action, revision);
    return ok(OmniCenterAccepted.parse({ taskId: task.id }), { status: 202, headers });
  } catch (error) { return handleError(error); }
}
