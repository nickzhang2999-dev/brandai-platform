import { createHash } from "node:crypto";
import sharp from "sharp";
import { z } from "zod";
import { SolEditRegion, SolEditRegionSummary, STUDIO_IMAGE_TOOL_MAX_PIXELS,
  StudioConversationPixels, StudioImageToolMask } from "@brandai/contracts";

const locationSource=StudioConversationPixels.innerType().extend({
  sourceSha256:z.string().regex(/^[a-f0-9]{64}$/),versionId:z.string().min(1).nullable(),
});
const located=SolEditRegion.options[0];
type Polygon=z.infer<typeof located>["editable"][number];
export const SolLocatedEdit = locationSource.extend({
  region:located,summary:SolEditRegionSummary.options[0],maskSha256:z.string().regex(/^[a-f0-9]{64}$/),
}).strict();
export const SolEditLocation=z.union([SolLocatedEdit,locationSource.extend({summary:SolEditRegionSummary.options[1]}).strict()]);

function isPolygon(points:Polygon) {
  const closed=points[0]!.every((value,i)=>value===points.at(-1)![i]);
  const ring=closed ? points.slice(0,-1) : points;
  if(ring.length<3 || new Set(ring.map(point=>point.join(","))).size!==ring.length)return false;
  const cross=([ax,ay]:Polygon[number],[bx,by]:Polygon[number],[cx,cy]:Polygon[number])=>(bx-ax)*(cy-ay)-(by-ay)*(cx-ax);
  for(const [i,a] of ring.entries()){
    const b=ring[(i+1)%ring.length]!;
    for(let j=i+2;j<ring.length;j++){
      if(i===0 && j===ring.length-1)continue;
      const c=ring[j]!, d=ring[(j+1)%ring.length]!;
      if(Math.max(a[0],b[0])<Math.min(c[0],d[0]) || Math.max(c[0],d[0])<Math.min(a[0],b[0]) ||
        Math.max(a[1],b[1])<Math.min(c[1],d[1]) || Math.max(c[1],d[1])<Math.min(a[1],b[1]))continue;
      if(cross(a,b,c)*cross(a,b,d)<=0 && cross(c,d,a)*cross(c,d,b)<=0)return false;
    }
  }
  return ring.reduce((area,[x,y],i)=>{
    const [nextX,nextY]=ring[(i+1)%ring.length]!;
    return area+x*nextY-y*nextX;
  },0)!==0;
}

export async function rasterizeSolEditMask(region:z.infer<typeof located>,{width,height}:z.infer<typeof StudioConversationPixels>) {
  if(!StudioConversationPixels.safeParse({width,height}).success || width*height>STUDIO_IMAGE_TOOL_MAX_PIXELS ||
    ![...region.editable,...region.protected].every(isPolygon))return;
  const draw=(points:Polygon,colour:"white"|"black")=>'<polygon fill="'+colour+'" points="'+points.map(p=>p.join(",")).join(" ")+'"/>';
  const svg=Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="'+width+'" height="'+height+
    '" viewBox="0 0 1000 1000" preserveAspectRatio="none"><rect width="1000" height="1000" fill="black"/>'+
    region.editable.map(points=>draw(points,"white")).join("")+region.protected.map(points=>draw(points,"black")).join("")+"</svg>");
  const pixels=await sharp(svg,{limitInputPixels:STUDIO_IMAGE_TOOL_MAX_PIXELS}).removeAlpha().greyscale().threshold(128).raw().toBuffer();
  let editablePixels=0;
  for(const pixel of pixels)if(pixel===255)editablePixels++;
  if(pixels.length!==width*height || !editablePixels || editablePixels===pixels.length)return;
  const png=await sharp(pixels,{raw:{width,height,channels:1}}).png().toBuffer();
  const mask=StudioImageToolMask.safeParse("data:image/png;base64,"+png.toString("base64"));
  if(!mask.success)return;
  return {mask:mask.data,maskSha256:createHash("sha256").update(png).digest("hex"),
    summary:{status:"located" as const,description:region.description,editablePixels,protectedPixels:pixels.length-editablePixels}};
}

export async function resolveSolEditLocation(source:z.infer<typeof locationSource>, proposal:unknown) {
  const parsed=SolEditRegion.safeParse(proposal);
  if(parsed.success && parsed.data.status==="located"){
    const rendered=await rasterizeSolEditMask(parsed.data,source);
    if(rendered)return SolLocatedEdit.parse({...source,region:parsed.data,summary:rendered.summary,maskSha256:rendered.maskSha256});
  }
  return SolEditLocation.parse({...source,summary:{status:"uncertain",
    reason:!parsed.success ? "没有收到与当前原稿对应的有效选区。"
      : parsed.data.status==="uncertain" ? parsed.data.reason
      : "模型返回的边界未能生成有效蒙版，请核对修改区域和保护区域。"}});
}
