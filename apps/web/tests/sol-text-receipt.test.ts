import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { pairSolText, solTextReservations, textLedger, verifiedInvalidOutput } from "../src/lib/sol-text-receipt";

const pass=randomUUID(),clientRequestId=randomUUID(),at="2026-12-13T00:00:00.000Z";
const ticket={state:"reserved" as const,pass,reserved:8,released:0,reservedAt:at};
const dispatch={at,pass,repair:false,event:{kind:"model_dispatch",call:1,clientRequestId}};
const response={at,pass,repair:false,event:{kind:"model_response",call:1,status:200,clientRequestId}};
const answer={at,pass,repair:false,event:{kind:"answer_received",seq:1,bytes:123}};
const raw={modelSteps:8,textReservations:[ticket],executionEvidence:[dispatch,response,answer]};

it("does not fabricate historical reservations or assume that HTTP success closed a turn",()=>{
  expect(solTextReservations({modelSteps:8,executionEvidence:raw.executionEvidence})).toEqual([]);
  const [item]=solTextReservations(raw,"FAILED");
  expect(item).toEqual({reserved:8,held:8,paired:1,unresolved:7,released:0,missingResponse:0,state:"unknown",
    requests:[{call:1,repair:false,status:200}]});
  expect(JSON.stringify(item)).not.toContain(clientRequestId);
  expect(pairSolText(textLedger.parse(raw),ticket).complete).toBe(true);
});

it("does not release on duplicate, out-of-order, mismatched or missing evidence",()=>{
  for(const executionEvidence of [
    [dispatch,response], [dispatch,answer], [response,dispatch,answer], [dispatch,response,response,answer],
    [dispatch,answer,response], [dispatch,{...response,event:{...response.event,status:503}},answer],
    [dispatch,{...response,repair:true},answer],[dispatch,{...response,pass:randomUUID()},answer],
    [dispatch,{...response,event:{...response.event,clientRequestId:randomUUID()}},answer],
    [dispatch,{...response,event:{...response.event,purpose:"compaction"}},answer],
    [dispatch,response,answer,{at,pass,repair:false,event:{kind:"runtime_exit",reason:"process",exitCode:1,signal:null}}],
  ]){
    expect(pairSolText(textLedger.parse({...raw,executionEvidence}),ticket).complete).toBe(false);
  }
});

it("distinguishes a completed hold from an interrupted second pass on the same task",()=>{
  const pass2=randomUUID();
  const rows=solTextReservations({modelSteps:8,textReservations:[
    {...ticket,state:"settled",released:7,closedAt:at},{...ticket,pass:pass2,reserved:7}],
    executionEvidence:[...raw.executionEvidence,{...dispatch,pass:pass2,event:{...dispatch.event,clientRequestId:randomUUID()}}],
  },"FAILED");
  expect(rows).toMatchObject([{state:"settled",held:1,paired:1,unresolved:0},
    {state:"unknown",held:7,paired:0,missingResponse:1,unresolved:7}]);
});

it("allows context recovery after a paired 400 but not a fresh dispatch while a response is unknown",()=>{
  const id=randomUUID();
  const summary={...dispatch,event:{...dispatch.event,clientRequestId:id,call:2,purpose:"compaction"}};
  const summaryResponse={...response,event:{...response.event,clientRequestId:id,call:2,purpose:"compaction"}};
  const firstError={...response,event:{...response.event,status:400}};
  const pending=textLedger.parse({...raw,executionEvidence:[dispatch,summary]});
  expect(pairSolText(pending,ticket).valid).toBe(false);
  const complete=textLedger.parse({...raw,executionEvidence:[dispatch,firstError,summary,summaryResponse,answer]});
  expect(pairSolText(complete,ticket)).toMatchObject({valid:true,paired:2,complete:true});
});

it("requires a host-confirmed invalid output in addition to the complete text receipt",()=>{
  const invalid={at,pass,repair:false,event:{kind:"invalid_output",detail:"shape"}};
  const decision={at,pass,repair:false,event:{kind:"repair_decision",issue:"fields",reason:"local_only",used:1,budget:8,remainingMs:3100}};
  const finish={at,pass,repair:false,event:{kind:"repair_outcome",result:"invalid",dispatchRecorded:false}};
  const valid=(executionEvidence:unknown[],outputRepairPass?:string)=>{
    const ledger=textLedger.parse({...raw,executionEvidence,outputRepairPass});
    return verifiedInvalidOutput(ledger,ticket,pairSolText(ledger,ticket));
  };
  const prefix=[dispatch,response,answer,invalid];
  const failed=[...prefix,decision,finish];
  expect(valid(failed)).toBe(true);
  for(const events of [
    [...prefix,decision], [...prefix,finish], [...prefix,decision,decision,finish],
    [{...dispatch,pass:randomUUID(),event:{...dispatch.event,clientRequestId:randomUUID()}},...failed],
    [{at,pass,repair:false,event:{kind:"context_compaction",phase:"failed",seq:0}},...failed],
    [...prefix,{...decision,event:{...decision.event,issue:"json"}},finish],
    [...prefix,finish,decision], [...failed,finish], [...failed,invalid],
    [dispatch,response,invalid,answer,decision,finish],
    [dispatch,{...response,event:{...response.event,status:400}},answer,invalid,decision,finish],
    [dispatch,response,{...answer,event:{...answer.event,bytes:0}},invalid,decision,finish],
    [...prefix,{...decision,event:{...decision.event,budget:3}},finish],
    [...prefix,{...decision,event:{...decision.event,used:2}},finish],
    [...prefix,{...decision,event:{...decision.event,remainingMs:0}},finish],
    [...prefix,decision,{...finish,repair:true}],
    [...prefix,decision,{...finish,event:{...finish.event,dispatchRecorded:true}}],
    [...prefix,decision,{...finish,pass:randomUUID()}],
    ...["cancelled","deadline","claim_failed","claimed","ticket_unavailable","budget"].map(reason=>
      [...prefix,{...decision,event:{...decision.event,reason}},finish]),
    ...["receipt_mismatch","interrupted","accepted","local","rejected"].map(result=>
      [...prefix,decision,{...finish,event:{...finish.event,result}}]),
  ])expect(valid(events)).toBe(false);
  expect(valid(failed,pass)).toBe(false);
  expect(valid(failed,randomUUID())).toBe(false);
  const id=randomUUID();
  const repair=[...prefix,{...decision,event:{...decision.event,reason:"claimed"}},
    {...dispatch,repair:true,event:{...dispatch.event,clientRequestId:id}},
    {...response,repair:true,event:{...response.event,clientRequestId:id}},
    {...answer,repair:true,event:{...answer.event,seq:3}},{...invalid,repair:true},
    {...finish,repair:true,event:{...finish.event,dispatchRecorded:true}}];
  expect(valid(repair,pass)).toBe(true);
  expect(valid(repair)).toBe(false);
  expect(valid(repair,randomUUID())).toBe(false);
  for(let i=0;i<repair.length;i++)expect(valid(repair.filter((_,n)=>n!==i),pass)).toBe(false);
});

it("only lets a terminal, tool-free skill refusal close a fully paired first answer",()=>{
  const issue={at,pass,repair:false,event:{kind:"invalid_output",detail:"本轮技能范围不符"}};
  const decision={at,pass,repair:false,event:{kind:"repair_decision",issue:"skill_scope",reason:"skill_required",used:1,budget:8,remainingMs:2500}};
  const finish={at,pass,repair:false,event:{kind:"repair_outcome",dispatchRecorded:false,result:"rejected"}};
  const valid=(events:unknown[],outputRepairPass?:string)=>{
    const ledger=textLedger.parse({...raw,executionEvidence:events,outputRepairPass});
    return verifiedInvalidOutput(ledger,ticket,pairSolText(ledger,ticket));
  };
  const chain=[dispatch,response,answer,issue,decision,finish];
  expect(valid(chain)).toBe(true);
  for(let i=0;i<chain.length;i++)expect(valid(chain.filter((_,j)=>j!==i))).toBe(false);
  for(const e of [
    {...decision.event,reason:"local_only"}, {...decision.event,issue:"fields"},
    {...decision.event,remainingMs:0},{...decision.event,used:2},
  ])expect(valid([dispatch,response,answer,issue,{...decision,event:e},finish])).toBe(false);
  expect(valid([dispatch,response,answer,{...issue,event:{...issue.event,detail:"json"}},decision,finish])).toBe(false);
  expect(valid([...chain,finish])).toBe(false);
  expect(valid([...chain.slice(0,-1),{...finish,event:{...finish.event,dispatchRecorded:true}}])).toBe(false);
  expect(valid([...chain.slice(0,-1),{...finish,event:{...finish.event,result:"invalid"}}])).toBe(false);
  expect(valid(chain,pass)).toBe(false);
});

it("uses a terminal host rejection only after one complete, tool-free repair",()=>{
  const id=randomUUID();
  const events=[
    dispatch,response,answer,
    {at,pass,repair:false,event:{kind:"invalid_output",detail:"json"}},
    {at,pass,repair:false,event:{kind:"repair_decision",issue:"json",reason:"claimed",used:1,budget:8,remainingMs:12000}},
    {...dispatch,repair:true,event:{...dispatch.event,clientRequestId:id,purpose:"final_output"}},
    {...response,repair:true,event:{...response.event,clientRequestId:id,purpose:"final_output"}},
    {...answer,repair:true,event:{...answer.event,seq:3}},
    {at,pass,repair:true,event:{kind:"repair_outcome",result:"rejected",dispatchRecorded:true}},
  ];
  function verified(executionEvidence:unknown[],outputRepairPass=pass){
    const ledger=textLedger.parse({...raw,executionEvidence,outputRepairPass});
    return verifiedInvalidOutput(ledger,ticket,pairSolText(ledger,ticket));
  }
  expect(verified(events)).toBe(true);
  expect(verified(events,randomUUID())).toBe(false);
  for(let index=0;index<events.length;index++)expect(verified(events.filter((_,n)=>n!==index))).toBe(false);
  const change=(indexes:number[],fields:object)=>events.map((item,n)=>
    indexes.includes(n)?{...item,event:{...item.event,...fields}}:item);
  for(const result of ["receipt_mismatch","interrupted","invalid","accepted","local"])
    expect(verified(change([8],{result}))).toBe(false);
  for(const invalid of [
    change([4],{used:2}),change([4],{remainingMs:0}),change([5,6],{purpose:"compaction"}),
    change([5,6],{purpose:undefined}),change([6],{status:429}),change([7],{seq:1}),change([7],{bytes:0}),
    change([8],{dispatchRecorded:false}),
    [...events.slice(0,-1),{at,pass,repair:true,event:{kind:"tool_start",tool:"query_objects",seq:2}},events.at(-1)],
    [...events,{at,pass,repair:true,event:{kind:"runtime_exit",reason:"timeout",exitCode:null,signal:null}}],
  ])expect(verified(invalid)).toBe(false);
});
