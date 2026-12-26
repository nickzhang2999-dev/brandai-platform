import type { SolCanvasTaskView, SolObjectBatch } from "@brandai/contracts";
import type { OwnedCanvasDocument } from "./owned-canvas-model";
import { getSceneFlags } from "./owned-canvas-operations";

type Intent = NonNullable<SolCanvasTaskView["editIntent"]>;
const quoted = /「([^」]*)」|“([^”]*)”|"([^"]*)"|‘([^’]*)’/g;
const substitution = /改成|改为|换成|替换为|替换成/;
const literal = (match: RegExpMatchArray) => match.slice(1).find(value => value !== undefined);
const replaced = (message: string, match: RegExpMatchArray) =>
  /(?:改成|改为|换成|替换为|替换成)\s*$/.test(message.slice(0, match.index));

// Only a requested, repeated original can be resolved locally. Do not infer the
// title from font size, frame order, a partial label, or a proposed new title.
export function pendingTextChoice(doc: OwnedCanvasDocument, intent: Intent) {
  const { message, protectedIds } = intent;
  const words = message.replace(quoted, "").replace(/\s+/g, "");
  const choose = /(?:让我|由我|等我|请我|我来).{0,4}(?:选|指定|确认)|(?:选定|指定|选择)(?:之)?后|先问我|先.{0,6}列出.{0,12}候选/;
  if (doc.warnings.length || !choose.test(words) || /(?:不要|不必|不用|别|无需).{0,2}(?:让我|问我|列出|等我)/.test(words)) return;
  const original = words.split(substitution, 1)[0]!;
  const names = [...message.matchAll(quoted)].filter(match => !replaced(message, match)).map(literal);
  const groups = new Map<string, string[]>();
  const flags = getSceneFlags(doc.items);
  for (const item of doc.items) {
    const state = flags.get(item.id);
    if (item.kind !== "text" || !item.text?.trim() || !state || state.hidden || state.locked ||
      (protectedIds && !protectedIds.includes(item.id))) continue;
    const ids = groups.get(item.text) ?? [];
    ids.push(item.id);
    groups.set(item.text, ids);
  }
  const named = [...groups].filter(([text, ids]) => ids.length > 1 &&
    (names.length ? names.includes(text) : original.includes(text)));
  if (named.length !== 1) return;
  return named[0]![1];
}

// This is a guard on an explicit copy substitution, never a source of tool
// arguments. Other edits on the chosen text (such as typography) keep their
// ordinary approval flow when the request does not bind a literal replacement.
export function requestedTextCopy(message: string) {
  const changes = [...message.matchAll(quoted)].filter(match => replaced(message, match));
  if (changes.length !== 1 || /(?:字体|颜色|字号|字重|位置|样式|角度|不要|不能|无需|不必)\s*(?:改成|改为|换成|替换为|替换成)\s*$/.test(message.slice(0, changes[0]!.index))) return;
  const value = literal(changes[0]!);
  if (!value) return;
  // A formatting request must not disable copy validation. Only recognize
  // additional instructions outside literal text and for this same selection.
  const extras = new Set<string>();
  for (const clause of message.replace(quoted,"，").replace(/\s+/g,"").split(/[,，、。；;！？]|并且?|顺便|另外|同时/u)) {
    const action = clause.replace(/^请?再?(?:将|把|让)?(?:该处|所选|选中)?(?:标题|文字|它)?/u,"");
    if (/(?:其他|其余|另外一|另一个|全部|所有|不要|无需|不用|不许|禁止|别再|不动|保持不变)/u.test(clause)) continue;
    if (/^(?:加粗|取消加粗|调整字重)/u.test(action)) extras.add("weight");
    if (/^(?:放大|缩小|(?:增大|加大|调整|调大|减小|调小)字号|字号(?:改|调|增|减))/u.test(action)) extras.add("size");
    if (/^(?:调色|加深颜色|调整颜色|改变颜色|改色|换色|(?:颜色|字色)(?:改|调|换|加深))/u.test(action)) extras.add("color");
    if (/^(?:居中|[左中右]对齐|调整对齐)/u.test(action)) extras.add("align");
    if (/^(?:移动|[上下左右]移|调整位置)/u.test(action)) extras.add("move");
    if (/^(?:旋转|调整角度)/u.test(action)) extras.add("rotate");
  }
  return { value, extras };
}

// A clarification grants a single target. A no-op on that target must not
// authorize another object or an implicit group move.
export function matchesChoice({ candidateId: id }: { candidateId?: string },
  plan: { operations: SolObjectBatch; affected: string[] }, requiredText?: ReturnType<typeof requestedTextCopy>) {
  if (!id) return true;
  if (plan.affected.length !== 1 || plan.affected[0] !== id || plan.operations.some(op => op.id !== id)) return false;
  if (!requiredText) return true;
  const { value, extras } = requiredText;
  return plan.operations.some(op => op.action === "text") && plan.operations.every(op => {
    if (op.action === "text") return op.value === value;
    if (op.action !== "typography") return extras.has(op.action);
    return Object.keys(op).every(field => field === "id" || field === "action" || extras.has(field));
  });
}

// Other questions can be answered in prose, even if a lookup happened to
// find repeated text. Only an explicit, complete choice needs a candidate ID.
export function needsTextChoice(doc: OwnedCanvasDocument, row: SolCanvasTaskView) {
  if (!row.question || !row.editIntent || !row.candidates?.length) return false;
  const ids = pendingTextChoice(doc, row.editIntent);
  return ids?.length === row.candidates.length && ids.every(id => row.candidates!.some(item => item.id === id));
}
