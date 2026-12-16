import { SolCanvasDelivery, type SolMemoryProduct } from "@brandai/contracts";
import type { OwnedCanvasDocument } from "./owned-canvas-model";
import { masterSources } from "./owned-master";
import { matchesSolObjectImpact } from "./sol-object-product";
import { applyDeliveryRequest, deliveryRequest, type DeliveryRequest } from "./sol-delivery-request";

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

export function compileDelivery(plan: SolCanvasDelivery, request: string | DeliveryRequest, source: string | undefined,
  read: Set<string>, excluded: string[]): SolCanvasDelivery | undefined {
  if (!validateDelivery(plan, source, read, excluded)) return;
  const compiled = applyDeliveryRequest(plan, typeof request === "string" ? deliveryRequest(request) : request);
  if (compiled && validateDelivery(compiled, source, read, excluded)) return compiled;
}
