import { z } from "zod";
import { savedExecutionEvent, SKILL_SCOPE_REJECTION } from "./sol-execution-evidence";

// The task row owns these reservations. A pass is also the foreign key of the
// existing executionEvidence entries, including the correction call (call=1).
const ticket = z.object({
  pass:z.string().uuid(), reserved:z.number().int().min(1).max(8), reservedAt:z.string().datetime(),
  review:z.enum(["selected_archive","returned_archive","saved_layer"]).optional(),
  state:z.enum(["reserved","settled","cancelled"]), released:z.number().int().min(0).max(8),
  closedAt:z.string().datetime().optional(),
}).strict().refine(t=>t.state==="reserved" ? !t.closedAt && !t.released :
  t.closedAt && (t.state==="cancelled" ? t.released===t.reserved : t.released<t.reserved));

export const textLedger = z.object({
  modelSteps:z.number().int().min(0).max(8).default(0),
  textReservations:z.array(ticket).max(8).default([]),
  executionEvidence:z.array(savedExecutionEvent).default([]),
  outputRepairPass:z.string().optional(),
});
type Ledger = z.infer<typeof textLedger>;
type Ticket = z.infer<typeof ticket>;
type Sent = {call:number;repair:boolean;clientRequestId:string;purpose?:string;status:number|null};

// model_dispatch is persisted *before* permitting the HTTP request. An unmatched
// entry cannot distinguish an interrupted send from a lost response.
export function pairSolText(ledger:Ledger, t:Ticket) {
  const requests:Sent[]=[];
  const answers=new Set<boolean>();
  let valid=true, exited=false, verifiedAnswers=true;
  const seen=new Set<string>();
  for(const {pass,repair,event} of ledger.executionEvidence){
    if(event.kind==="model_dispatch" && event.clientRequestId){
      if(seen.has(event.clientRequestId))valid=false;
      seen.add(event.clientRequestId);
    }
    if(pass!==t.pass)continue;
    if(event.kind==="runtime_exit")exited=true;
    if(event.kind==="answer_received"){
      const last=requests.at(-1);
      if(!last || last.repair!==repair || last.status===null || last.status<200 || last.status>=300 || answers.has(repair))
        verifiedAnswers=false;
      answers.add(repair);
    }
    if(event.kind!=="model_dispatch" && event.kind!=="model_response")continue;
    const {clientRequestId,call,purpose}=event;
    if(!clientRequestId){valid=false;continue;}
    if(event.kind==="model_dispatch"){
      // A new ID cannot turn a missing response into permission to retry.
      if(exited || answers.has(repair) || requests.some(r=>r.status===null) || requests.length>=t.reserved ||
        call!==1+requests.filter(r=>r.repair===repair).length ||
        (repair && (call!==1 || !verifiedAnswers || ledger.outputRepairPass!==t.pass || !answers.has(false))))valid=false;
      requests.push({call,repair,clientRequestId,purpose,status:null});
    }else{
      const sent=requests.find(r=>r.call===call && r.repair===repair && r.clientRequestId===clientRequestId && r.purpose===purpose);
      if(!sent || sent.status!==null)valid=false;
      else sent.status=event.status;
    }
  }
  const paired=requests.filter(r=>r.status!==null).length;
  const complete=valid && verifiedAnswers && !exited && paired>0 && paired===requests.length && requests.every(r=>answers.has(r.repair));
  return {valid,exited,requests,paired,complete};
}

// A terminal schema failure can follow a complete DSH answer. Only the host
// can attest the decision and outcome. HTTP responses alone are insufficient.
export function verifiedInvalidOutput(ledger:Ledger,t:Ticket,pairs:ReturnType<typeof pairSolText>) {
  if(!pairs.complete || pairs.requests.some(r=>r.status===null || r.status<200 || r.status>=300))return false;
  if(ledger.executionEvidence.some(e=>!ledger.textReservations.some(p=>p.pass===e.pass)))return false;
  const rows=ledger.executionEvidence.filter(e=>e.pass===t.pass);
  const end=rows.findIndex(e=>e.event.kind==="answer_received");
  const answer=rows[end],issue=rows[end+1],decision=rows[end+2],finish=rows.at(-1);
  if(!answer || answer.event.kind!=="answer_received" || !answer.event.bytes || answer.repair ||
    issue?.event.kind!=="invalid_output" || issue.repair || decision?.event.kind!=="repair_decision" || decision.repair ||
    finish?.event.kind!=="repair_outcome" || (finish.event.result!=="invalid" && finish.event.result!=="rejected"))return false;
  if(rows.slice(0,end).some(e=>e.repair || e.event.kind==="invalid_output" ||
    e.event.kind==="repair_decision" || e.event.kind==="repair_outcome" ||
    (e.event.kind==="context_compaction" && e.event.phase==="failed")))return false;
  const {reason,budget,used,remainingMs}=decision.event;
  const corrected=reason==="claimed";
  if(!remainingMs || budget!==t.reserved || used+Number(corrected)!==pairs.paired ||
    corrected!==(ledger.outputRepairPass===t.pass) || finish.repair!==corrected ||
    finish.event.dispatchRecorded!==corrected)return false;
  const correction=rows.slice(end+3,-1);
  // This host refusal follows the initial, verified answer. Do not apply the
  // rule to historical failures lacking its marker, or to a repair attempt.
  if(decision.event.issue==="skill_scope" || reason==="skill_required"){
    return reason==="skill_required" && decision.event.issue==="skill_scope" &&
      issue.event.detail===SKILL_SCOPE_REJECTION && finish.event.result==="rejected" &&
      !correction.length && (ledger.outputRepairPass===undefined ||
        ledger.textReservations.some(p=>p.pass===ledger.outputRepairPass && p.state==="settled"));
  }
  if(!corrected){
    // No correction was sent. A previous pass may already own the only repair.
    const prior=ledger.textReservations.some(p=>p.pass===ledger.outputRepairPass && p.state==="settled");
    if(ledger.outputRepairPass!==undefined && !prior)return false;
    return finish.event.result==="invalid" && !correction.length && ((reason==="local_only" && decision.event.issue==="fields") ||
      (reason==="budget" && used===budget) || (reason==="ticket_unavailable" && prior && used<budget));
  }
  // Repair is tool-free and bounded to one request. Its ordinal restarts at 1.
  const [sent,response,second,invalid]=correction;
  if(!correction.every(e=>e.repair) || sent?.event.kind!=="model_dispatch" ||
    response?.event.kind!=="model_response" || second?.event.kind!=="answer_received" ||
    !second.event.bytes || second.event.seq<=answer.event.seq)return false;
  // The host reports "rejected" after validating the correction receipt and
  // rejecting its content (e.g. the wrong skill). Unlike a second schema error,
  // this path emits no second invalid_output. Require the final-only call.
  if(finish.event.result==="rejected")return correction.length===3 && sent.event.purpose==="final_output";
  return correction.length===4 && invalid?.event.kind==="invalid_output";
}

// Project only request ordinals and HTTP status. Missing historical tickets
// cannot be reconstructed from modelSteps, which was a net counter.
export function solTextReservations(raw:unknown,status?:string) {
  const ledger=textLedger.safeParse(raw);
  if(!ledger.success)return [];
  return ledger.data.textReservations.map(t=>{
    const {valid,exited,requests,paired,complete}=pairSolText(ledger.data,t);
    const held=t.reserved-t.released;
    const uncertain=!valid || (t.state==="reserved" && (exited || !!status && status!=="RUNNING")) ||
      (t.state==="settled" && (!complete || held!==paired)) || (t.state==="cancelled" && !!requests.length);
    return {reserved:t.reserved,released:t.released,held,paired,unresolved:Math.max(0,held-paired),
      missingResponse:requests.length-paired,state:uncertain?"unknown" as const:t.state,
      requests:requests.map(({call,repair,status})=>({call,repair,status}))};
  });
}
