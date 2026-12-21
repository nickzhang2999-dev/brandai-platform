import type { SolWorkActivity } from "@brandai/contracts";
import { savedExecutionEvent } from "./sol-execution-evidence";

type Result = SolWorkActivity["recent"][number]["result"];
function toolResult(outcome:string|null|undefined,error:boolean|null):Result {
  if(error)return "failed";
  switch(outcome){
    case "empty":return "empty";
    case "ok":case "found":case "read":case "compared":case "selected":return "confirmed";
    case null:case undefined:case "choose":case "already_returned":return "returned";
    default:return "blocked";
  }
}

// This is a bounded, read-only projection of a single, already authorized task.
// Never treat a successful HTTP response as a valid design or a canvas write.
export function solWorkActivity(input:unknown,status:string):SolWorkActivity|undefined {
  if(!input || typeof input!=="object" || !("executionEvidence" in input) || status==="PENDING")return;
  const rows=input.executionEvidence;
  if(!Array.isArray(rows) || !rows.length)return;
  const recent:SolWorkActivity["recent"]=[];
  let current:SolWorkActivity["current"]=null;
  let partial=rows.length>96;
  let lastQueryPass:string | undefined;
  for(const row of rows.slice(-96)){
    const parsed=savedExecutionEvent.safeParse(row);
    if(!parsed.success){partial=true;current=null;lastQueryPass=undefined;continue;}
    const {event,repair}=parsed.data;
    switch(event.kind){
      case "tool_start":
        current=event.tool==="unknown" ? null : event.tool;
        break;
      case "tool_result": {
        current=null;
        const result=toolResult(event.outcome,event.error);
        const previous=recent.at(-1);
        const query=event.tool==="query_objects" && result==="confirmed";
        if(query && lastQueryPass===parsed.data.pass && previous?.action==="query_objects" && previous.result==="confirmed"){
          previous.count=(previous.count??1)+1;
        }else if(event.tool!=="unknown"){
          recent.push({action:event.tool,result});
        }else partial=true;
        lastQueryPass=query ? parsed.data.pass : undefined;
        break;
      }
      case "model_dispatch":
        current=repair?"repair":event.purpose==="compaction"?"summary":"model";
        break;
      case "model_response":
        current=event.status>=200 && event.status<300 ? (repair?"repair":event.purpose==="compaction"?"summary":"checking") : null;
        break;
      case "answer_received": current="checking";break;
      case "runtime_exit":
        if(event.lastToolEvent==="tool_start" && event.lastTool && event.lastTool!=="unknown"){
          recent.push({action:event.lastTool,result:"interrupted"});
        }
        current="stopping";
        break;
      case "context_compaction":
        if(event.phase==="started")current="summary";
        if(event.phase==="completed" || event.phase==="failed"){
          recent.push({action:"summary",result:event.phase==="failed"?"failed":"confirmed"});
          current=null;
        }
        break;
      case "repair_decision": current=event.reason==="claimed"?"repair":null;break;
      case "repair_outcome":
        // A first-answer skill rejection closes the ledger without ever
        // attempting a correction. Do not present one as a failed operation.
        if(event.result!=="rejected" || repair || event.dispatchRecorded)
          recent.push({action:"repair",result:event.result==="accepted" || event.result==="local" ? "confirmed" : "failed"});
        current=null;
        break;
      case "invalid_output":current=null;break;
    }
  }
  if(status!=="RUNNING")current=null;
  if(!recent.length && !current)return;
  return {current,recent:recent.slice(-8),partial:partial || recent.length>8};
}
