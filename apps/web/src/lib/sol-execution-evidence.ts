import { SolReadTool, SolReferenceLookupIssue, SolSkillName } from "@brandai/contracts";
import { z } from "zod";

export const SOL_CONTEXT_WINDOW_CAUSE = "本轮对话超出模型上下文上限。";
export const SOL_CONTEXT_WINDOW_MESSAGE = SOL_CONTEXT_WINDOW_CAUSE + "请选择「从新需求开始」，提交精简后的要求";
export const SOL_CONTEXT_RESUME_MESSAGE = SOL_CONTEXT_WINDOW_CAUSE + "可精简本次要求后在原任务继续。系统会重新核对上次成功保存的方案和资料";
export const SOL_MODEL_OUTPUT_LIMIT_MESSAGE = "模型答复达到长度上限，未交付完整方案";

const call = z.number().int().min(1).max(8);
const seq = z.number().int().nonnegative();
const purpose = z.enum(["compaction","final_output"]).optional();
const clientRequestId = z.string().uuid().optional().catch(undefined);
const providerRequestId = z.string().regex(/^(?:req_[a-z0-9]{16,64}|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/i)
  .optional().catch(undefined);
const tool=z.union([SolReadTool,z.literal("skill"),z.literal("unknown")]);
// Child frames may attest runtime facts only. Repair decisions and process exits belong to the host.
export const runtimeEvent = z.discriminatedUnion("kind", [
  z.object({ kind:z.literal("model_dispatch"), call, clientRequestId, purpose }),
  z.object({ kind:z.literal("model_response"), call, clientRequestId, providerRequestId, purpose, status:z.number().int().min(100).max(599) }),
  z.object({ kind:z.literal("context_compaction"), phase:z.enum(["pruned","started","summarized","completed","failed"]), seq }),
  z.object({ kind:z.literal("tool_start"), tool, seq }),
  z.object({ kind:z.literal("tool_result"), tool,
    outcome:z.enum(["selected","choose","empty",...SolReferenceLookupIssue.options,"ok","object_missing","object_protected","unsupported_document","unsupported_action",
      "invalid_parameters","invalid_geometry","empty_style","outside_frame","too_many_affected","no_change","goal_mismatch",
      "candidate_mismatch","product_mismatch","read_current_objects_first","excluded_copy","disabled","invalid_query","unsupported_filter","duplicate","limit","already_returned","read","compared","found","conflict","stale","invalid_request","image_unavailable","unknown_reference","photo_details_unproven","research_paused"]).nullish().catch(null),
    skill:SolSkillName.nullable().catch(null), error:z.boolean().nullable(), seq }),
  z.object({ kind:z.literal("answer_received"), bytes:z.number().int().nonnegative(), seq }),
]);
export const executionEvent = z.discriminatedUnion("kind", [
  ...runtimeEvent.options,
  z.object({ kind:z.literal("runtime_exit"), lastTool:tool.optional(),
    lastToolEvent:z.enum(["tool_start","tool_result"]).optional(), reason:z.enum(["transport","protocol","budget","context","output_limit",
    "incomplete","sequence","tool_scope","cancelled","timeout","io_limit","killed","process"]), exitCode:z.number().int().nonnegative().max(255).nullable(),
    signal:z.enum(["SIGTERM","SIGKILL","SIGABRT","SIGSEGV"]).nullable() }),
  z.object({ kind:z.literal("invalid_output"), detail:z.string().max(220) }),
  z.object({ kind:z.literal("repair_decision"),
    issue:z.enum(["json","shape","fields","preview_format","preview_mismatch","observation","skill_scope"]),
    reason:z.enum(["claimed","local_only","budget","deadline","cancelled","ticket_unavailable","claim_failed","skill_required"]),
    used:call, budget:call, remainingMs:z.number().int().nonnegative() }),
  z.object({ kind:z.literal("repair_outcome"), dispatchRecorded:z.boolean(),
    result:z.enum(["accepted","local","invalid","interrupted","receipt_mismatch","rejected"]) }),
]);
export type ExecutionEvent = z.infer<typeof executionEvent>;
export const SKILL_SCOPE_REJECTION="本轮技能范围不符";
export type ExecutionJournal = {
  record(event:ExecutionEvent, repair:boolean):Promise<void>;
  claimRepair():Promise<boolean>;
};
export const savedExecutionEvent = z.object({
  at:z.string(), pass:z.string(), repair:z.boolean(), event:executionEvent,
});
