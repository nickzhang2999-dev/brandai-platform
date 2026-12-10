import {z} from "zod";
import {SolReferenceCard,SolResearchCase} from "./sol-poster-brief";

export const SolCaseResearchCommand=z.discriminatedUnion("action",[
  z.object({action:z.literal("start"),requestId:z.string().uuid(),query:z.string().trim().min(1).max(256),mode:z.enum(["fast","deep"])}).strict(),
  z.object({action:z.literal("cancel"),id:z.string().regex(/^[a-f0-9]{64}$/)}).strict(),
]);
export type SolCaseResearchCommand=z.infer<typeof SolCaseResearchCommand>;

export const SolCaseResearchView=z.object({
  id:z.string().regex(/^[a-f0-9]{64}$/),mode:z.enum(["fast","deep"]),
  state:z.enum(["queued","researching","reranking","complete","cancelled","failed"]),
  query:z.string(),fast:z.array(SolReferenceCard).max(6),cases:z.array(SolResearchCase).max(4),withdrawn:z.boolean().optional(),
});
export type SolCaseResearchView=z.infer<typeof SolCaseResearchView>;
