import { createHash } from "node:crypto";
import sharp from "sharp";
import { SolImageMeasurements, type SolResearchCase } from "@brandai/contracts";
import { prisma } from "@brandai/db";
import { getCase } from "./service";
import { PublishedCase, sha256 } from "./protocol";
import { readInspirationImage } from "./image-store";
import { hashStudioPayload } from "../studio-generation-policy";

export const measurementKey=(libraryId:string,caseId:string,version:string,imageId:string)=>
  "sol-pixels:v1:"+createHash("sha256").update(JSON.stringify([libraryId,caseId,version,imageId])).digest("hex");

/** Measurements of actual image pixels. They do not identify objects, text, materials or design intent. */
export async function measureDesignImage(bytes:Buffer):Promise<SolImageMeasurements|null> {
  if(bytes.length===0 || bytes.length>24*1024*1024)return null;
  try{
    const src=sharp(bytes,{limitInputPixels:40_000_000,failOn:"error"}), meta=await src.metadata();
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
  const key=(imageId:string)=>measurementKey(c.libraryId!,c.id,c.version,imageId);
  const entries=await prisma.inspirationEmbedding.findMany({where:{workspaceId:ws,key:{in:item.images.map(i=>key(i.imageId))}},select:{key:true,payloadJson:true}});
  for(const image of item.images){
    const payload=entries.find(e=>e.key===key(image.imageId))?.payloadJson, cached=SolImageMeasurements.safeParse(payload);
    if(cached.success){image.measurements=cached.data;continue;}
    if(!compute || image!==item.images[0])continue;
    const step=await getCase(ws,c.id,undefined,c.libraryId);
    if(!step.case.analysisAllowed)continue;
    // Both retrieval and version fingerprints must address the same signed revision.
    const version=hashStudioPayload([c.libraryId,c.id,step.case.revision]);
    if(version!==c.version)continue;
    const bound=PublishedCase.parse(step.row.body).images.find(i=>i.image_id===image.imageId);
    if(!bound)continue;
    const file=await readInspirationImage(step.row,bound.path,step.activeRelease,step.snapshotVersion===3);
    if(!file)continue;
    const data=Buffer.from(file.bytes);
    if(sha256(data)!==file.sha256)continue;
    const measurement=await measureDesignImage(data);
    if(measurement){
      image.measurements=measurement;
      const cacheKey=key(image.imageId);
      await prisma.inspirationEmbedding.upsert({where:{workspaceId_key:{workspaceId:ws,key:cacheKey}},
        create:{workspaceId:ws,key:cacheKey,payloadJson:measurement},update:{payloadJson:measurement}});
    }
  }
}
