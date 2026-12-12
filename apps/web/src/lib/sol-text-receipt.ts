import { z } from "zod";
import { savedExecutionEvent } from "./sol-execution-evidence";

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
