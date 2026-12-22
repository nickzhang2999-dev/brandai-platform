import { createHash } from "node:crypto";
import sharp from "sharp";
import { SolImageMeasurements, type SolResearchCase } from "@brandai/contracts";
import { prisma } from "@brandai/db";
import { getCase } from "./service";
import { PublishedCase, sha256 } from "./protocol";
import { readInspirationImage } from "./image-store";
import { readSnapshotImageMeasurements } from "./snapshot-image-measurements";
import { readOmniPolicy } from "../omni-policy";
import { hashStudioPayload } from "../studio-generation-policy";

export const measurementKey=(libraryId:string,caseId:string,version:string,imageId:string)=>
  "sol-pixels:v1:"+createHash("sha256").update(JSON.stringify([libraryId,caseId,version,imageId])).digest("hex");

/** Measurements of actual image pixels. They do not identify objects, text, materials or design intent. */
export async function measureDesignImage(bytes:Buffer, timeoutSeconds?:number):Promise<SolImageMeasurements|null> {
  if(bytes.length===0 || bytes.length>24*1024*1024)return null;
  try{
    const src=sharp(bytes,{limitInputPixels:40_000_000,failOn:"error"});
    if(timeoutSeconds)src.timeout({seconds:timeoutSeconds});
    const meta=await src.metadata();
    if(!meta.width||!meta.height)return null;
    const raster=await src.rotate().resize(36,36,{fit:"fill"}).toColourspace("srgb").ensureAlpha().raw().toBuffer();
    const buckets=new Map<number,{count:number;r:number;g:number;b:number}>(), bins=Array<number>(9).fill(0);
    let visible=0;
    for(let y=0;y<36;y++)for(let x=0;x<36;x++){
      const n=(36*y+x)*4, r=raster[n]!,g=raster[n+1]!,b=raster[n+2]!,alpha=raster[n+3]!/255;
      const index=Math.floor(y/12)*3+Math.floor(x/12);
      // Brightness is measured over white; invisible RGB bytes must never contribute to the palette.
      bins[index]!+=(0.2126*r+0.7152*g+0.0722*b)*alpha+255*(1-alpha);
      if(alpha<0.1)continue;
      visible+=alpha;
      const id=(r>>5)*64+(g>>5)*8+(b>>5), bucket=buckets.get(id)??{count:0,r:0,g:0,b:0};
      bucket.count+=alpha;bucket.r+=r*alpha;bucket.g+=g*alpha;bucket.b+=b*alpha;buckets.set(id,bucket);
    }
    if(!visible)return null;
    const palette=[...buckets.values()].sort((a,b)=>b.count-a.count).slice(0,3).map(bucket=>
      "#"+[bucket.r,bucket.g,bucket.b].map(v=>Math.round(v/bucket.count).toString(16).padStart(2,"0")).join(""));
    const rotated=(meta.orientation??1)>=5;
    return {width:rotated?meta.height:meta.width,height:rotated?meta.width:meta.height,palette,
      lightness:bins.map(sum=>Math.round(100*sum/(255*144)))};
  }catch{return null;}
}

/** Bounded by selected images. Use a separate versioned namespace within the existing scoped feature cache. */
export async function addKnownImageMeasurements(ws:string,item:SolResearchCase,compute:boolean) {
  const c=item.key;
  if(c.kind!=="inspiration" || !c.libraryId || !item.images.length)return;
  const {libraryId}=c, step=await getCase(ws,c.id,undefined,libraryId);
  const current=step.case, snapshot=step.snapshotVersion===3;
  if(!current.analysisAllowed || hashStudioPayload([libraryId,c.id,current.revision])!==c.version)return;
  const currentImages=new Set(current.images.map(i=>i.imageId));
  const images=item.images.filter(i=>currentImages.has(i.imageId));
  if(snapshot){
    const measured=await readSnapshotImageMeasurements(libraryId,images.map(i=>({caseId:c.id,revision:current.revision,imageId:i.imageId})));
    for(const image of images){
      const pixels=measured.get(c.id)?.get(image.imageId);
      if(pixels)image.measurements=pixels;
    }
  }
  const key=(imageId:string)=>measurementKey(libraryId,c.id,c.version,imageId);
  const pending=images.filter(i=>!i.measurements);
  if(!pending.length)return;
  const entries=await prisma.inspirationEmbedding.findMany({where:{workspaceId:ws,key:{in:pending.map(i=>key(i.imageId))}},select:{key:true,payloadJson:true}});
  for(const image of pending){
    const cached=SolImageMeasurements.safeParse(entries.find(e=>e.key===key(image.imageId))?.payloadJson);
    if(cached.success)image.measurements=cached.data;
  }
  const first=item.images[0];
  if(!compute || !first || first.measurements || !currentImages.has(first.imageId))return;
  const bound=PublishedCase.parse(step.row.body).images.find(i=>i.image_id===first.imageId);
  if(!bound)return;
  // Cached measurements are metadata. Inspecting the source file is a
  // distinct permission, checked only when this turn needs to read pixels.
  if(!(await readOmniPolicy()).allowImages)return;
  const file=await readInspirationImage(step.row,bound.path,step.activeRelease,snapshot);
  if(!file)return;
  const bytes=Buffer.from(file.bytes);
  if(sha256(bytes)!==file.sha256)return;
  const measurement=await measureDesignImage(bytes);
  if(!measurement)return;
  first.measurements=measurement;
  const cacheKey=key(first.imageId);
  await prisma.inspirationEmbedding.upsert({where:{workspaceId_key:{workspaceId:ws,key:cacheKey}},
    create:{workspaceId:ws,key:cacheKey,payloadJson:measurement},update:{payloadJson:measurement}});
}
