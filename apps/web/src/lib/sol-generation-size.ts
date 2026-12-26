import { resolveGenerationSize, SolDesignDraft, type SolDesignPlan } from "@brandai/contracts";

type Ratio = SolDesignPlan["items"][number]["ratio"];
type Pixels = { width: number; height: number };
const tier = "1K";

/** Only the structured ratio controls a new Sol generation. Never infer a
 * higher tier, a custom size or permission to crop from model prose. */
export function solGenerationSize(ratioKey: Ratio = "1:1") {
  const sizeSelection = { ratioKey, resolutionTier: tier } as const;
  const { width, height } = resolveGenerationSize(sizeSelection);
  return { sizeSelection, requestedSize: { width, height } };
}

export function plannedPixelLabel(size: Pixels, resolution: string) {
  return "预计归档 " + size.width + " × " + size.height + " 像素 · " + resolution;
}

export const solGenerationSizeInstructions = "本轮 design.items 生图固定为 " + tier + "，归档宽×高（像素）为 " +
  SolDesignDraft.shape.ratio.options.map(ratio => {
    const { width, height } = solGenerationSize(ratio).requestedSize;
    return ratio + " 对应 " + width + "×" + height;
  }).join("、") + "。只用 ratio 指定画幅，界面会显示像素。正文勿另行承诺分辨率。用户明确要求其他尺寸时先询问是否接受可用尺寸。";

// Check literal size claims without rewriting any user copy. Dimensions of
// inputs, layout details and physical products do not set the output size.
function conflicts(text: string, targets: Pixels[]) {
  const prose = text.normalize("NFKC")
    .replace(/“[^”]*”|"[^"]*"|「[^」]*」|『[^』]*』|‘[^’]*’|'[^']*'/gu, "")
    .replace(/(?:写上|写着|文字为|文案为|标注|印上|标题为|text\s+(?:says|is))[^,。;!?\n]*/giu, "");
  const claims = /(?<![\d.])(?:([1-9]\d{1,4})\s*(?:px|像素)?\s*[x×*乘]\s*([1-9]\d{1,4})(?!\d)|([1-9]\d?)\s*k(?![a-z\d]))/giu;
  for (const claim of prose.matchAll(claims)) {
    const before = prose.slice(0, claim.index).trimEnd();
    const after = prose.slice(claim.index! + claim[0].length).trimStart();
    // A model identifier, product feature or internal layout measurement
    // is not a promise about the dimensions of the delivered file.
    if (/[a-z_]$/iu.test(prose.slice(0, claim.index)) ||
        (claim[3] && /^(?:金|电影质感|影像风格|拍摄|摄影)/u.test(after)) ||
        (!claim[3] && /^(?:(?:px|像素)\s*)?(?:的\s*)?(?:网格|栅格|方格|点阵|二维码|图标|缩略图)/iu.test(after))) continue;
    if (/^(?:cm|mm|inch|厘米|毫米|英寸|显示器|屏幕|电视|摄像头|色温|质感|字样|改为|改成)/iu.test(after) ||
        /(?:素材|参考图|原图|输入图|选区|蒙版|图标|留白区|无需|不要|不支持)(?:尺寸|分辨率)?\s*(?:为|是|:)?\s*$/u.test(before)) continue;
    if (claim[3] ? claim[3] + "K" !== tier :
      !targets.some(size => size.width === Number(claim[1]) && size.height === Number(claim[2]))) return true;
  }
  return false;
}

export function solGenerationSizeIssue(plan: SolDesignPlan, message = "") {
  const targets = plan.items.map(item => solGenerationSize(item.ratio).requestedSize);
  const problem = "方案中的尺寸与 " + tier + " 可用尺寸不一致。请按各稿预计归档的宽高修改方案后再确认。";
  for (const [index, item] of plan.items.entries()) {
    const fields = [item.title, item.scene, item.direction, ...(item.techniques ?? []).map(t => t.application)];
    if (fields.some(text => text && conflicts(text, [targets[index]!]))) return "第 " + (index + 1) + " 稿 · " + problem;
  }
  if (conflicts(plan.rationale ?? "", targets)) return problem;
  if (conflicts(message, targets)) return "本轮要求的尺寸与 " + tier + " 可用尺寸不一致。请先核对各稿宽高，再调整需求或方案。";
}
