import { SolReadTool, SolReferenceLookupIssue, SolSkillName } from "@brandai/contracts";
import { z } from "zod";

const call = z.number().int().min(1).max(8);
const seq = z.number().int().nonnegative();
const clientRequestId = z.string().uuid().optional().catch(undefined);
const providerRequestId = z.string().regex(/^(?:req_[a-z0-9]{16,64}|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/i)
  .optional().catch(undefined);
export const executionEvent = z.discriminatedUnion("kind", [
  z.object({ kind:z.literal("model_dispatch"), call, clientRequestId }),
  z.object({ kind:z.literal("model_response"), call, clientRequestId, providerRequestId, status:z.number().int().min(100).max(599) }),
  z.object({ kind:z.literal("tool_result"), tool:z.union([SolReadTool,z.literal("skill"),z.literal("unknown")]),
    outcome:z.enum(["selected","choose","empty",...SolReferenceLookupIssue.options,"disabled","invalid_query","unsupported_filter","duplicate","limit","already_returned","read","compared","found","conflict","stale","invalid_request","image_unavailable","unknown_reference","photo_details_unproven"]).nullish().catch(null),
    skill:SolSkillName.nullable().catch(null), error:z.boolean().nullable(), seq }),
  z.object({ kind:z.literal("answer_received"), bytes:z.number().int().nonnegative(), seq }),
  z.object({ kind:z.literal("invalid_output"), detail:z.string().max(220) }),
]);
export type ExecutionEvent = z.infer<typeof executionEvent>;
export type ExecutionJournal = {
  record(event:ExecutionEvent, repair:boolean):Promise<void>;
  claimRepair():Promise<boolean>;
};
export const savedExecutionEvent = z.object({
  at:z.string(), pass:z.string(), repair:z.boolean(), event:executionEvent,
});
