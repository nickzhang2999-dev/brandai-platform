import { StudioWorkflowTarget, type SolCanvasTaskView, type VisualFidelityCheck, type VisualFidelityConstraint, type VisualFidelityReport } from "@brandai/contracts";
import { getSceneFlags } from "./owned-canvas-operations";
import type { OwnedCanvasItem } from "./owned-canvas-model";
import { bounds, intersects, rotate, type Bounds } from "./owned-canvas-engine/geometry";
import type { OwnedExportScene } from "./owned-canvas-export";
import { canvasReviewFinding, hasCanvasReviewCoverage, missingCanvasDetail } from "./sol-frame-review";
import { fillAlpha } from "./sol-object-frame-impact";
import { defectPixels } from "./sol-defect-box";

/** Only identify potential regions in the authorized raster. A material placed
 * next to a generated image is not necessarily its original, or even visible. */
function draftRegions(scene:OwnedExportScene, materials:ReadonlySet<string>, available:number) {
  const { frame, document } = scene, view = frame ?? scene.bounds;
  const covers:Bounds[] = [];
  const regions:{item:OwnedCanvasItem;material:boolean; location:string}[] = [];
  for (let i=document.items.length-1;i>=0;i--) {
    const item=document.items[i]!;
    if (!item.opacity || item.hidden) continue;
    const image=item.kind==="image";
    if (!image && !((item.kind==="frame" || (item.kind==="shape" && item.shape==="rect")) &&
      item.opacity===1 && fillAlpha(item.fill)===1)) continue;
    const origin=rotate({x:item.x-view.x,y:item.y-view.y},-(frame?.rotation??0));
    const rotation=item.rotation-(frame?.rotation??0);
    const box=bounds([{...item,...origin,rotation}])!;
    const x=Math.max(0,box.x), y=Math.max(0,box.y);
    const right=Math.min(view.w,box.x+box.w), bottom=Math.min(view.h,box.y+box.h);
    if (right<=x || bottom<=y || covers.some(b=>b.x<=x && b.y<=y && b.x+b.w>=right && b.y+b.h>=bottom)) continue;
    // A covering image might be transparent. Do not nominate the image under
    // it as a separate reference, or infer product occlusion from the boxes.
    if (rotation===0 && item.opacity===1) covers.push(box);
    if (!image) continue;
    const pct=(n:number,total:number)=>Math.round(100*n/total)+"%";
    regions.push({item,material:materials.has(item.url!),
      location:`横向 ${pct(x,view.w)}–${pct(right,view.w)}，纵向 ${pct(y,view.h)}–${pct(bottom,view.h)}`});
  }
  if (regions.length<2) return [];
  const candidates=regions.filter(r=>r.material);
  const reference=candidates.length===1 ? candidates[0] : undefined;
  const drafts=regions.reverse().filter(r=>r!==reference);
  // Keep every measurement and never present a sampled subset as the whole set.
  if (drafts.length>available) return [];
  const compare=reference ? "候选参照区（"+reference.location+"）" : "同图其他区域的对应主体，未指定原件";
  return drafts.map(draft=>({...draft,compare}));
}

export function canvasStructureChecks(scene:OwnedExportScene, materials:ReadonlySet<string>, available:number):VisualFidelityConstraint[] {
  return draftRegions(scene,materials,available).map(({compare,location},i)=>({
    id:"structure-"+(i+1),source:"user",strength:"soft",target:"图区 "+(i+1)+"（"+location+"）",
    attribute:"按整张渲染图的百分比找到本图区，对照"+compare+"。区域只供定位，先确认两边清楚可见、确属同一主体，勿将装饰、阴影、不同商品或风格参考当作部件。",
    expected:"逐幅独立核对可见部件数量、连接点和连接关系、额外或缺失的附属物。observation 写本幅部位与现象，evidence 写对照区位置、对应结构及差异。可见不符用 fail。主体不明、遮挡、裁切或视角导致证据不足用 unknown 并说明原因。不得推测不可见部分。"+
      "仅在 fail 且能完整定位单个局部问题时可附 defectBox 数组 [左,上,右,下]。以本图区左上角为 [0,0]、右下角为 [1000,1000]，按本图区自身宽高的千分比填整数。细长部件先沿轮廓核对两端、转折和连接点，再框住完整可见范围。若只能定位一段、边界不清或框超过本图区四分之一，省略框并保留文字依据。"
  }));
}

const difference="可见结构有差异 · ";

type ReviewRaster = {width:number;height:number;sizes:ReadonlyMap<string,{width:number;height:number}>};

function visibleHint(scene:OwnedExportScene, item:OwnedCanvasItem, raster:ReviewRaster, hint:VisualFidelityCheck["defectBox"]) {
  const size=raster.sizes.get(item.url!);
  if(!hint || !size || item.groupId || scene.frame?.rotation ||
      Math.abs((item.w/item.h)/(size.width/size.height)-1)>1e-4)return;
  const px=defectPixels(hint,size);
  if(!px)return;
  // Keep a full pixel of clearance in the flattened review as well.
  const view=scene.frame ?? scene.bounds, margin=Math.max(view.w/raster.width,view.h/raster.height);
  const sx=item.w/size.width, sy=item.h/size.height;
  if(!(margin>0 && px.w*sx>2*margin && px.h*sy>2*margin))return;
  return {x:item.x+px.left*sx-margin,y:item.y+px.top*sy-margin,w:px.w*sx+2*margin,h:px.h*sy+2*margin};
}

function overlaps(a:Bounds,b:Bounds) {
  return a.x<b.x+b.w && a.y<b.y+b.h && a.x+a.w>b.x && a.y+a.h>b.y;
}

// Map by the issued check ID, before evidence is reordered by severity. The
// provider cannot choose an object ID. Never project a clipped subview as a full source.
export function canvasRepairTargets(scene:OwnedExportScene, materials:ReadonlySet<string>, available:number,
  report:VisualFidelityReport|null, evidence:readonly string[], raster:ReviewRaster) {
  type Targets=NonNullable<NonNullable<SolCanvasTaskView["visual"]>["repairTargets"]>;
  const result:Targets=[];
  if(!hasCanvasReviewCoverage(report))return result;
  const drafts=draftRegions(scene,materials,available);
  if(drafts.length!==report.checks.length-1)return result;
  const items=scene.document.items, flags=getSceneFlags(items);
  drafts.forEach(({item,material},index)=>{
    const area=index+1,check=report.checks[area]!;
    if(material || check.status!=="fail" || !detail(check).descriptive ||
        !evidence.some(row=>row.startsWith(difference+"图区 "+area+" · ")))return;
    const target=StudioWorkflowTarget.safeParse({shapeId:item.id,assetSha256:item.assetSha256});
    const state=flags.get(item.id);
    if(!target.success || !item.assetId || !state || state.locked || state.hidden || item.opacity!==1 ||
        item.assetId.startsWith("sdl_") || item.crop || item.flipX || item.flipY || item.rotation!==0)return;
    if(item.frameId){
      const parent=items.find(it=>it.id===item.frameId) ?? scene.frame;
      if(!parent || parent.id!==item.frameId || parent.rotation || parent.frameId || parent.locked ||
        item.x<parent.x || item.y<parent.y || item.x+item.w>parent.x+parent.w || item.y+item.h>parent.y+parent.h)return;
    }
    const hint=visibleHint(scene,item,raster,check.defectBox);
    const overlaid=items.slice(items.indexOf(item)+1).some(it=>{
      if(it.hidden || !it.opacity)return false;
      const box=bounds([it])!;
      if(!overlaps(box,item))return false;
      // Native text is clipped to its own rectangle by renderOwnedReviewSvg.
      // Other overlays, uncertain masks and unrelated containers stay blocked.
      return !hint || it.kind!=="text" || it.frameId!==item.frameId || it.groupId!==undefined ||
        it.rotation!==0 || it.opacity!==1 || flags.get(it.id)?.locked!==false || intersects(box,hint);
    });
    if(!overlaid)result.push({...target.data,area,...(hint && {defectBox:check.defectBox})});
  });
  return result;
}
const uncertain="结构待核对 · ";
const pendingOverview="整体待核对 · 仅取得局部结构差异的依据。";
const noComparison="本次渲染不足以确认与原件一致，交付前仍需人工核对。";
// A visual service can report observations, never acceptance or a separate
// source inspection. Keep ordinary advice such as “通过调整留白…” intact.
function verdict(text:string) {
  return /通过(?=$|[\s\p{P}]|了?(?:本次|本轮|全部|最终)?(?:审稿|审核|验收|核验|检查|评审))/u.test(text) ||
    /(?:可(?:以)?|能够|建议|适合|直接|放心)(?:直接|正式|立即|放心)?(?:交付|上线|发布|定稿)|\b(?:pass(?:ed)?|approved|ready for delivery)\b/iu.test(text);
}
function sourceClaim(text:string) {
  return text.split(/[，。！？；,!?;\n]/u).some(clause=>
    /原件|原图|源图|原稿|实物|原始(?:照片|素材|图片)/u.test(clause) &&
    !/(?:请|建议|需要|仍需|待|未能|无法|未)(?:人工|另行|再)?(?:核对|对照|比对|核实)|(?:原件|原图|实物)(?:不在|未提供|未展示|不可见)/u.test(clause));
}

function detail(check:VisualFidelityCheck) {
  function observation(text="") {
    // A label on a card is only a reference within the raster, not a verified source.
    const local=check.id==="review" ? text : text.replace(/(?:原件|原图)(?:对照)?卡/gu,"参照区");
    const safe=local.split(/(?<=[。！？；!?;\n])/u).filter(part=>!verdict(part) && !sourceClaim(part)).join("").trim();
    return missingCanvasDetail(safe) ? "" : safe;
  }
  const region=observation(check.objectRegion), seen=observation(check.observation), basis=observation(check.evidence);
  const text=region && (seen || basis) ? [region.slice(0,60),seen.slice(0,105),basis].filter(Boolean).join(" · ") : "";
  const located=region && !/^(?:整图|全图|画面|图片|画面整体|整个画面)$/u.test(region);
  const unclear=/看不清|不确定|(?:无法|难以)(?:确认|判断|确定|看清|辨认|识别|定位)/u.test(seen+basis);
  return {descriptive:!!(located && seen && basis && seen!==basis && !unclear),text};
}

/** Input has already been bound to the exact plan, revision and render hash by
 * reviewFidelity. "valid" means useful observations, never approval to ship. */
export function canvasReviewEvidence(report:VisualFidelityReport|null, layout:string[]) {
  if (!hasCanvasReviewCoverage(report)) return;
  const review=canvasReviewFinding(report);
  const summary=review && detail(review).text;
  const rows=report.checks.slice(1).map((check,i)=>{
    const {descriptive,text}=detail(check);
    const label=!descriptive || check.status==="unknown" ? uncertain :
      check.status==="fail" ? difference : "同图结构观察 · ";
    return (label+"图区 "+(i+1)+" · "+(text || "未取得两处可定位的对应结构，请核对可见范围和遮挡。")).slice(0,320);
  });
  // An inconclusive overview cannot erase a located defect. A passing region
  // alone cannot stand in for the requested overall review.
  const differences=rows.filter(s=>s.startsWith(difference));
  if (!summary && !differences.length) return;
  const overview=summary ? (review?.status==="fail" ? "画面问题 · " : "画面观察 · ")+summary.slice(0,310) : pendingOverview;
  return [...differences,overview,...rows.filter(s=>!s.startsWith(difference)),...layout];
}

/** Only server-authored row prefixes are used to surface a contradiction.
 * Never promote the model's free-form interpretation into a sign-off. */
export function guardCanvasRecommendation(advice:string, evidence:readonly string[]):string {
  const differences=evidence.filter(line=>line.startsWith(difference));
  if (differences.length) {
    const pending=evidence.filter(line=>line.startsWith(uncertain)).length;
    return differences.join("\n")+"\n"+(evidence.includes(pendingOverview) ? pendingOverview : "")+
      (pending ? "另有 "+pending+" 处结构待核对。" : "")+"请先核对部件和连接关系，修正后再复审。";
  }
  const pending=evidence.find(line=>line.startsWith(uncertain));
  const blanketMatch=/(?:商品|产品|主体|结构|部件|两稿|各稿)(?:外观|结构|数量|细节)?(?:完全|都|均|基本|保持)?(?:一致|相符|相同|无差异|无问题)/u;
  if (!verdict(advice) && !sourceClaim(advice) && !blanketMatch.test(advice)) return advice;
  return pending ?? (evidence.length ? noComparison : "未取得本轮有效的渲染证据，只能核对画布布局。");
}
