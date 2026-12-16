import { SolCanvasDelivery, type SolMemoryProduct } from "@brandai/contracts";
import type { OwnedCanvasDocument } from "./owned-canvas-model";
import { masterSources } from "./owned-master";
import { matchesSolObjectImpact } from "./sol-object-product";

// Reuse one explicit image (or its aligned stack). Without a selection, an
// unambiguous image is the only safe default. Never choose across products.
export function deliverySource(doc: OwnedCanvasDocument, workspace: string, selected: string[], product?: SolMemoryProduct) {
  const id = selected[0] ?? doc.items.find(item => item.kind === "image")?.id;
  if (!id) return;
  try {
    const sources = masterSources(doc, id, workspace);
    const ids = new Set(sources.map(s => s.id));
    if (selected.some(s => !ids.has(s)) ||
        (!selected.length && doc.items.some(s => s.kind === "image" && !ids.has(s.id))) ||
        !matchesSolObjectImpact(doc, [...ids], product, selected)) return;
    return id;
  } catch { return; }
}

export function validateDelivery(plan: SolCanvasDelivery, source: string | undefined, read: Set<string>, excluded: string[]) {
  if (!source || plan.sourceId !== source || !read.has(source)) return false;
  const lines = [plan.title, plan.kicker, plan.subtitle];
  return !lines.some(line => line && excluded.some(term => term && line.includes(term)));
}

// Treat unambiguous, labelled quotations as data from this turn. Neither the
// model nor a format-repair pass gets to paraphrase them. No approval is implied.
export function compileDelivery(plan: SolCanvasDelivery, message: string, source: string | undefined,
  read: Set<string>, excluded: string[]): SolCanvasDelivery | undefined {
  if (!validateDelivery(plan, source, read, excluded)) return;
  const specified: Partial<Pick<SolCanvasDelivery, "title" | "subtitle" | "kicker">> = {};
  const line = /(?:^|[，,。；;、！!\n])[ \t]*(?:请)?(主标题|标题|副标题|眉题)[ \t]*(?:原样|原封不动)?(?:使用|保留|设为|改为|写作|写成|写|用|为|是)?[ \t]*[：:]?[ \t]*(?:「([^「」\r\n]*)」|“([^“”\r\n]*)”|"([^"\r\n]*)")[ \t]*(?=$|[，,。；;、！!\n])/gu;
  for (const match of message.matchAll(line)) {
    const key = match[1] === "眉题" ? "kicker" : match[1] === "副标题" ? "subtitle" : "title";
    const value = (match[2] ?? match[3] ?? match[4] ?? "").trim();
    if (specified[key] !== undefined && specified[key] !== value) return;
    specified[key] = value;
  }
  const compiled = SolCanvasDelivery.safeParse({ ...plan, ...specified });
  if (!compiled.success || !validateDelivery(compiled.data, source, read, excluded)) return;
  return compiled.data;
}
