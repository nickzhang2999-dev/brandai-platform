import type {SolMemoryProduct,SolPosterInput} from "@brandai/contracts";
import type {OwnedCanvasDocument} from "./owned-canvas-model";
import {selectedLayerFacts} from "./sol-canvas-layer";

export type MeasuredLayout=SolMemoryProduct & {centerX:number;revision:number};

export function measureMemoryLayout(doc:OwnedCanvasDocument|null,target:SolPosterInput["target"],revision:number):MeasuredLayout|null{
  if(!doc)return null;
  const item=doc.items.find(i=>i.id===target.shapeId && i.assetSha256===target.assetSha256);
  if(!item?.assetId || !item.opacity)return null;
  const box=selectedLayerFacts(doc,target)?.frameLayout;
  if(!box || box.width<=0 || box.height<=0 || box.left<0 || box.top<0 ||
    box.left+box.width>1+1e-9 || box.top+box.height>1+1e-9)return null;
  return {assetId:item.assetId,assetSha256:target.assetSha256,centerX:box.left+box.width/2,revision};
}

export function describeLayout(side:"left"|"right",product:SolMemoryProduct|undefined,measured:MeasuredLayout|null|undefined){
  const wanted=side==="left"?"左半区":"右半区";
  if(!measured || !product || measured.assetId!==product.assetId || measured.assetSha256!==product.assetSha256)
    return "已确认条件：商品图层中心位于画框"+wanted+"。请选择已保存画框中的对应独立商品图层以核对。";
  const matches=side==="left"?measured.centerX<0.5:measured.centerX>0.5;
  return "当前画布第 "+measured.revision+" 版 · 图层中心距画框左边 "+Number((measured.centerX*100).toFixed(2))+"% · "+
    (matches?"符合":"未达到")+"已确认的"+wanted+"条件。";
}
