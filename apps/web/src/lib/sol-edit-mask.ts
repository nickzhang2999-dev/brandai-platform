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
const samePoint=(a:Polygon[number],b:Polygon[number])=>a[0]===b[0] && a[1]===b[1];
export const SolLocatedEdit = locationSource.extend({
  region:located,summary:SolEditRegionSummary.options[0],maskSha256:z.string().regex(/^[a-f0-9]{64}$/),
}).strict();
export const SolEditLocation=z.union([SolLocatedEdit,locationSource.extend({summary:SolEditRegionSummary.options[1]}).strict()]);

function isPolygon(points:Polygon) {
  const closed=samePoint(points[0]!,points.at(-1)!);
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

async function renderSolEditMask(region:z.infer<typeof located>,{width,height}:z.infer<typeof StudioConversationPixels>) {
  if(!StudioConversationPixels.safeParse({width,height}).success || width*height>STUDIO_IMAGE_TOOL_MAX_PIXELS)
    return {reason:"原稿像素尺寸超出局部蒙版支持范围。"};
  // Coordinate rounding can repeat adjacent vertices. Removing zero-length edges keeps the painted shape.
  const clean=(polygon:Polygon)=>polygon.filter((point,index)=>index===0 || !samePoint(point,polygon[index-1]!));
  const editable=region.editable.map(clean), protectedRegions=region.protected.map(clean);
  if(![...editable,...protectedRegions].every(isPolygon))
    return {reason:"选区边界有自交、重叠或退化点，请核对路径形状。"};
  const draw=(points:Polygon,colour:"white"|"black")=>'<polygon fill="'+colour+'" points="'+points.map(p=>p.join(",")).join(" ")+'"/>';
  const svg=Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="'+width+'" height="'+height+
    '" viewBox="0 0 1000 1000" preserveAspectRatio="none"><rect width="1000" height="1000" fill="black"/>'+
    editable.map(points=>draw(points,"white")).join("")+protectedRegions.map(points=>draw(points,"black")).join("")+"</svg>");
  const pixels=await sharp(svg,{limitInputPixels:STUDIO_IMAGE_TOOL_MAX_PIXELS}).removeAlpha().greyscale().threshold(128).raw().toBuffer();
  let editablePixels=0;
  for(const pixel of pixels)if(pixel===255)editablePixels++;
  if(pixels.length!==width*height)return {reason:"蒙版尺寸和原稿像素未对齐。"};
  if(!editablePixels)return {reason:"扣除保护区后没有可修改的像素，请核对区域是否重叠。"};
  if(editablePixels===pixels.length)return {reason:"选区占满整张原稿，未留下保护区域。"};
  const png=await sharp(pixels,{raw:{width,height,channels:1}}).png().toBuffer();
  const mask=StudioImageToolMask.safeParse("data:image/png;base64,"+png.toString("base64"));
  if(!mask.success)return {reason:"蒙版编码超出局部编辑的输入限制。"};
  return {mask:mask.data,maskSha256:createHash("sha256").update(png).digest("hex"),
    summary:{status:"located" as const,description:region.description,editablePixels,protectedPixels:pixels.length-editablePixels}};
}

export async function rasterizeSolEditMask(region:z.infer<typeof located>,pixels:z.infer<typeof StudioConversationPixels>) {
  const rendered=await renderSolEditMask(region,pixels);
  if(rendered.mask)return rendered;
}

export async function resolveSolEditLocation(source:z.infer<typeof locationSource>, proposal:unknown) {
  const parsed=SolEditRegion.safeParse(proposal);
  let reason="没有收到与当前原稿对应的有效选区。";
  if(parsed.success){
    if(parsed.data.status==="uncertain")reason=parsed.data.reason;
    else{
      const rendered=await renderSolEditMask(parsed.data,source);
      if(rendered.mask)return SolLocatedEdit.parse({...source,region:parsed.data,summary:rendered.summary,maskSha256:rendered.maskSha256});
      reason=rendered.reason??reason;
    }
  }
  return SolEditLocation.parse({...source,summary:{status:"uncertain",reason}});
}
