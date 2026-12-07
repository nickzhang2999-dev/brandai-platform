import { SolLayerChange, StudioGenerationView, type SolPosterReceipt } from "@brandai/contracts";
import { z } from "zod";
import { getSceneFlags } from "../../lib/owned-canvas-operations";
import { assertOwnedDocumentWritable, validateOwnedCanvasItems, type OwnedCanvasItem, type OwnedCanvasDocument } from "../../lib/owned-canvas-model";

export const SolCanvasCommand = z.discriminatedUnion("kind", [
  z.object({kind:z.literal("layer"),change:SolLayerChange}).strict(),
  z.object({kind:z.literal("detail"),modules:z.array(z.object({
    title:z.string().min(1).max(60),image:StudioGenerationView.innerType().shape.results.element
  }).strict()).min(1).max(3)}).strict(),
]);

export function solDetailFrameId(briefId: string) {
  return "shape:sol_detail_" + briefId;
}

export function hasSolDetailPage(doc: OwnedCanvasDocument | null, briefId: string) {
  const placed = doc?.source.novartSolDetailPages;
  return Array.isArray(placed) && placed.includes(briefId) &&
    !!doc?.items.some(item => item.kind === "frame" && item.id === solDetailFrameId(briefId) && !item.hidden);
}

export function placeSolDesign(doc:OwnedCanvasDocument, workspaceId:string, row:Pick<SolPosterReceipt,"id"|"target">, command:z.infer<typeof SolCanvasCommand>) {
  assertOwnedDocumentWritable(doc);
  const target=doc.items.find(item=>item.id===row.target.shapeId);
  if(target?.kind!=="image" || target.assetSha256!==row.target.assetSha256)throw new Error("所选作品已变化，请重新选择。");
  if(command.kind==="layer"){
    const flags=getSceneFlags(doc.items).get(target.id);
    if(!flags || flags.hidden || flags.locked)throw new Error("请先显示并解锁所选图层。");
    const replacement=command.change.kind==="opacity"?{...target,opacity:command.change.value}:{...target,flipX:command.change.value};
    const items=doc.items.map(item=>item===target?replacement:item);
    validateOwnedCanvasItems(items);
    return {...doc,items};
  }
  const frameId=solDetailFrameId(row.id);
  const previous=doc.source.novartSolDetailPages;
  if(Array.isArray(previous) && previous.includes(row.id))return doc;
  const width=720, padding=24;
  const left=doc.items.reduce((x,i)=>Math.max(x,i.x+i.w),0)+80;
  let top=padding;
  const base={rotation:0,opacity:1,parentId:doc.pageId,frameId};
  const blocks:OwnedCanvasItem[]=[];
  command.modules.forEach(({title,image},index)=>{
    if(image.url!=="/api/workspaces/"+encodeURIComponent(workspaceId)+"/assets/"+encodeURIComponent(image.assetId)+"/raw")
      throw new Error("模块图片与当前品牌不匹配。");
    blocks.push({...base,kind:"text",id:frameId+"_title_"+index,x:left+padding,y:top,w:width,h:60,fontSize:26,text:title,fill:"#171717"});
    top+=68;
    const height=width*image.height/image.width;
    blocks.push({...base,kind:"image",id:frameId+"_image_"+index,x:left+padding,y:top,w:width,h:height,url:image.url,
      assetId:image.assetId,assetSha256:image.assetSha256,versionId:image.versionId});
    top+=height+padding;
  });
  const frame:OwnedCanvasItem={...base,kind:"frame",id:frameId,frameId:undefined,x:left,y:0,w:width+padding*2,h:top,text:"商品详情页",fill:"#ffffff"};
  const items=[...doc.items,frame,...blocks];
  validateOwnedCanvasItems(items);
  return {...doc,items,source:{...doc.source,novartSolDetailPages:[...(Array.isArray(previous)?previous:[]),row.id]}};
}
