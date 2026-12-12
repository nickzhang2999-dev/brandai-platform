"use client";

import { useEffect, useState } from "react";
import { SolPosterReceipt } from "@brandai/contracts";

export function useCanvasBrief(base:string,userId:string,id:string|undefined,refresh:number) {
  const key=JSON.stringify([base,userId,id,refresh]);
  const [state,setState]=useState<{key:string;receipt?:SolPosterReceipt;error?:string}>();
  useEffect(()=>{
    if(!id){setState(undefined);return;}
    const controller=new AbortController();
    async function read(briefId:string){
      try{
        const response=await fetch(base+"?canvasSource="+encodeURIComponent(briefId),{
          headers:{"X-Novart-User":userId},cache:"no-store",
          signal:AbortSignal.any([controller.signal,AbortSignal.timeout(10000)])});
        if(!response.ok)throw new Error();
        const receipt=SolPosterReceipt.parse(await response.json());
        if(receipt.id!==briefId)throw new Error();
        if(!controller.signal.aborted)setState({key,receipt});
      }catch{
        if(!controller.signal.aborted)setState({key,error:"暂时无法核对原对话，请刷新记录。"});
      }
    }
    void read(id);
    return ()=>controller.abort();
  },[base,userId,id,key]);
  return state?.key===key?state:undefined;
}
