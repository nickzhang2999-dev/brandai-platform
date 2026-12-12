import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { pairSolText, solTextReservations, textLedger } from "../src/lib/sol-text-receipt";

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
