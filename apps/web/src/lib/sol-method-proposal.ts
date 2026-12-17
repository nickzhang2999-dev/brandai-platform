import { SolMethodProposal, SolMethodUse } from "@brandai/contracts";
import { z } from "zod";

export type SessionMethods = {
  search:(args:unknown)=>Promise<{status:string}>;
  read:(args:unknown)=>Promise<{status:string}>;
  resolve:(ref:string)=>Pick<SolMethodUse,"methodId"|"version"|"validation"> & {detailHash?:string} | undefined;
};

const proposals=z.array(SolMethodProposal).max(2);
type Data = Record<string, unknown>;
function object(input:unknown):input is Data {
  return typeof input==="object" && input!==null && !Array.isArray(input);
}

// Process only authored positions. Model input and saved attributions have
// deliberately incompatible shapes. Never take method identity from prose.
export function bindOmniProposals(raw:Data, methods?:SessionMethods) {
  const output = structuredClone(raw);
  let count=0;
  function bind(location:Data) {
    if (!Object.hasOwn(location,"methodUses")) return;
    const values=proposals.parse(location.methodUses);
    const seen=new Set<string>();
    location.methodUses=values.map(({methodRef,application,check})=>{
      const key=methods?.resolve(methodRef);
      if (!key?.detailHash || seen.has(key.methodId)) throw new Error("unverified method");
      seen.add(key.methodId);
      count++;
      return SolMethodUse.parse({methodId:key.methodId,version:key.version,validation:key.validation,application,check});
    });
  }
  bind(output);
  const general=count;
  for (const group of [output.design,output.directions]) {
    if (!object(group)) continue;
    if (Object.hasOwn(group,"methodUses")) throw new Error("invalid attribution position");
    if (Array.isArray(group.items)) for (const item of group.items) if (object(item)) bind(item);
  }
  if (general && (count>general || output.design!=null)) throw new Error("ambiguous attribution");
  return output;
}
