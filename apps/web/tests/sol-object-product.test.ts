import { compileDelivery, deliverySource, validateDelivery } from "../src/lib/sol-delivery";
import { deliveryRequest } from "../src/lib/sol-delivery-request";
import type { Prisma } from "@brandai/db";
import type { StudioProjectContextSnapshot } from "@brandai/contracts";
import { beforeEach, expect, it, vi } from "vitest";
import { emptyOwnedDocument, type OwnedCanvasItem } from "../src/lib/owned-canvas-model";
import { ApiException } from "../src/lib/api-exception";
import { matchesSolObjectImpact, requireSolObjectProduct, resolveSolObjectProduct } from "../src/lib/sol-object-product";

const { trust, lock, list } = vi.hoisted(() => ({ trust: vi.fn(), lock: vi.fn(), list: vi.fn() }));
vi.mock("../src/lib/studio-brand-materials", () => ({ requireTrustedStudioBrandProjectMaterial: trust }));
vi.mock("../src/lib/studio-project-materials", () => ({ listStudioProjectMaterials: list }));
vi.mock("../src/lib/studio-decomposition", () => ({ lockStudioLayerAsset: lock }));
vi.mock("../src/lib/sol-decomposition-target", () => ({
  isSolDecompositionItem: (item: OwnedCanvasItem) => item.id === "shape:layer",
}));

const db = {} as Prisma.TransactionClient;
const a = { assetId: "assetA", assetSha256: "a".repeat(64) };
const b = { ...a, assetId: "assetB" }; // Same bytes, distinct projects' product evidence.
const raw = (id: string) => "/api/workspaces/ws/assets/" + id + "/raw";
const product = { ...a, width: 200, height: 200, name: "台灯", role: "PRODUCT" as const, versionId: null };
const context: StudioProjectContextSnapshot = {
  projectId: "p", revision: 10, updatedAt: null, master: null, materials: [product],
  facts: { goal: "展示台灯", audience: "学生", visualRequirements: "保留灯罩", approvedCopy: "柔和暖光" },
};
const neutral = { product: "当前设计画布", goal: "", audience: "", visualRequirements: "", approvedCopy: "" };
const box = { x: 0, y: 0, w: 200, h: 200, rotation: 0, opacity: 1 };
const image: OwnedCanvasItem = { ...box, ...a, id: "shape:a", kind: "image", url: raw(a.assetId) };
const title: OwnedCanvasItem = { ...box, id: "shape:title", kind: "text", text: "标题" };
const frame: OwnedCanvasItem = { ...box, id: "shape:frame", kind: "frame" };
const badge: OwnedCanvasItem = { ...box, id: "shape:badge", kind: "shape", shape: "rect" };
const clone = { ...image, id: "shape:clone" };
const other = { ...clone, ...b, url: raw(b.assetId) };
const doc = (...items: OwnedCanvasItem[]) => ({ ...emptyOwnedDocument(), items });
const selected = (items: OwnedCanvasItem[], scope = context) =>
  resolveSolObjectProduct(db, "ws", "p", doc(...items), items.map(item => item.id), scope);

beforeEach(() => {
  vi.resetAllMocks();
  trust.mockImplementation(async (_db, _ws, _project, id: string) => ({
    fileName: id + ".png", url: raw(id), imageUrl: "https://files.example.invalid/photo", generationVersionId: null,
  }));
});

it("uses one verified product for an explicit image, its duplicates, title and vector shapes", async () => {
  const expected = { memoryProduct: a, product: "assetA.png", ...context.facts };
  expect(await selected([image])).toEqual(expected);
  trust.mockClear();
  expect(await selected([title, clone, badge, image])).toEqual(expected);
  expect(trust).toHaveBeenCalledTimes(1);
  expect(trust).toHaveBeenCalledWith(db, "ws", "p", a.assetId, a.assetSha256);
  expect(await resolveSolObjectProduct(db, "ws", "p", doc(image, title, other), [image.id, title.id], context)).toEqual(expected);
});

it("never infers a product from page contents, a mixed group, a frame or a partial selection", async () => {
  const grouped = { ...image, groupId: "group:g" };
  const nested = doc(frame, grouped, { ...other, frameId: frame.id, groupId: "group:g" }, title);
  for (const ids of [[], [title.id], [frame.id], [image.id], [image.id, "shape:gone"]])
    expect(await resolveSolObjectProduct(db, "ws", "p", nested, ids, context)).toEqual(neutral);
  for (const invalid of [other, { ...clone, assetSha256: "e".repeat(64) }, { ...clone, assetId: undefined },
    { ...clone, hidden: true }, { ...clone, locked: true }, { ...clone, id: "shape:layer" }])
    expect(await selected([image, invalid, title])).toEqual(neutral);
  expect(trust).not.toHaveBeenCalled();
});

it("allows only the selected asset's memory and withholds product-specific project facts when unmatched", async () => {
  expect(await selected([other, title])).toEqual({ ...neutral, memoryProduct: b, product: "assetB.png" });
  expect(await selected([image], { ...context, materials: [product, { ...product, ...b }] }))
    .toEqual({ ...neutral, memoryProduct: a, product: "assetA.png" });
  expect(await selected([title], { ...context, materials: [] }))
    .toEqual({ ...neutral, goal: context.facts.goal, audience: context.facts.audience });
  await expect(selected([image], { ...context, projectId: "other" })).rejects.toMatchObject({ status: 409 });
});

it("binds every displayed image to the same version and refuses ambiguous legacy file URLs", async () => {
  expect(await selected([image, { ...clone, versionId: "old" }])).toEqual(neutral);
  expect(await selected([image, { ...clone, url: other.url }])).toEqual(neutral);
  const legacy = { ...clone, url: "https://files.example.invalid/photo" };
  const row = { assetId: a.assetId, url: legacy.url, sha256: a.assetSha256 };
  list.mockResolvedValueOnce([row, { ...row, assetId: b.assetId }]).mockResolvedValueOnce([row]);
  expect(await selected([legacy])).toEqual(neutral);
  expect(await selected([legacy, image])).toMatchObject({ memoryProduct: a });
});

it("applies a product's evidence to matching copies and text, never to a different or unverified image", () => {
  const canvas = doc(image, clone, title, badge);
  expect(matchesSolObjectImpact(canvas, [title.id, badge.id, clone.id], a, [image.id])).toBe(true);
  expect(matchesSolObjectImpact(canvas, [image.id], a)).toBe(true);
  expect(matchesSolObjectImpact(canvas, ["shape:missing"], a, [image.id])).toBe(false);
  for (const target of [other, { ...clone, assetId: undefined }, { ...clone, assetSha256: "b".repeat(64) },
    { ...clone, url: other.url }, { ...clone, versionId: "old" }, { ...clone, id: "shape:layer" }]) {
    const nested = doc(frame, image, { ...target, frameId: frame.id });
    const affected = [frame.id, target.id];
    expect(matchesSolObjectImpact(nested, affected, a, [image.id])).toBe(false);
    expect(matchesSolObjectImpact(nested, affected)).toBe(true);
  }
});

it("revalidates project links on approval even without memory evidence, and does not hide permission or DB failures", async () => {
  const approve = () => requireSolObjectProduct(db, "ws", "p", doc(image), [image.id], a, true);
  await approve();
  expect(lock).toHaveBeenCalledTimes(1);
  expect(lock).toHaveBeenCalledWith(db, "ws", "p", a.assetId);
  await expect(requireSolObjectProduct(db, "ws", "p", doc(other), [other.id], a)).rejects.toMatchObject({ status: 409 });
  for (const status of [404, 409, 422]) {
    trust.mockRejectedValue(new ApiException(status, "不可用"));
    expect(await selected([image, title])).toEqual(neutral);
    await expect(approve()).rejects.toMatchObject({ status: 409 });
  }
  for (const error of [new ApiException(403, "权限已撤回"), new Error("DB unavailable")]) {
    trust.mockRejectedValue(error);
    await expect(selected([image])).rejects.toBe(error);
  }
});

it("only offers a master for an unambiguous, visible, in-scope image or aligned image stack", () => {
  const both = doc(image, other);
  expect(deliverySource(doc(title, image), "ws", [])).toBe(image.id);
  expect(deliverySource(both, "ws", [])).toBeUndefined();
  expect(deliverySource(both, "ws", [image.id], a)).toBe(image.id);
  expect(deliverySource(both, "ws", [other.id], a)).toBeUndefined();
  expect(deliverySource(both, "ws", [image.id, other.id])).toBeUndefined();
  expect(deliverySource(doc(image, title), "ws", [image.id, title.id])).toBeUndefined();
  expect(deliverySource(doc(image), "other", [image.id])).toBeUndefined();
  expect(deliverySource(doc({ ...image, locked: true }), "ws", [image.id])).toBeUndefined();
  const pair = [image, other].map(item => ({ ...item, groupId: "group:stack" }));
  expect(deliverySource(doc(...pair), "ws", [other.id, image.id])).toBe(other.id);
  expect(deliverySource(doc(...pair), "ws", [image.id], a)).toBeUndefined();
  expect(deliverySource(doc(pair[0]!, { ...pair[1]!, x: 5 }), "ws", [image.id])).toBeUndefined();
});

it("requires an exact read and checks every channel copy field against withdrawn text", () => {
  const plan = { sourceId: image.id, layout: "poster", sizes: ["portrait"], title: "春光" } as const;
  const check = (id: string, read: string[], text = {}) =>
    validateDelivery({ ...plan, sizes: [...plan.sizes], ...text }, id, new Set(read), ["永久"]);
  expect(check(image.id, [image.id])).toBe(true);
  expect(check(image.id, [other.id])).toBe(false);
  expect(check(other.id, [image.id])).toBe(false);
  for (const field of ["title", "kicker", "subtitle"])
    expect(check(image.id, [image.id], { [field]: "永久有效" })).toBe(false);
});

it("preserves current label-bound copy across model revisions and fails closed on conflicting claims", () => {
  const plan = { sourceId:image.id, layout:"editorial" as const, title:"系列主视觉", subtitle:"原副标题" };
  const build = (message:string) => compileDelivery({ ...plan, sizes:["square"] }, message, image.id, new Set([image.id]), ["永久"]);
  expect(build("做一套春季上新。主标题原样使用「绿意入室」，眉题「SPRING  /  01」，副标题「藤枝扩香  ·  绿意入室」。"))
    .toMatchObject({ title:"绿意入室", kicker:"SPRING  /  01", subtitle:"藤枝扩香  ·  绿意入室" });
  expect(build('标题：“抬头，见山”，副标题用"自在"。')).toMatchObject({ title:"抬头，见山", subtitle:"自在" });
  expect(build("不要用标题「旧版」，请把副标题「旧文案」移开。")).toMatchObject(plan);
  expect(build("主标题「秋」，标题「冬」。")).toBeUndefined();
  expect(build("眉题「永久有效」")).toBeUndefined();
  expect(build("主标题「」")).toBeUndefined();
  expect(build("主标题「" + "字".repeat(81) + "」")).toBeUndefined();
});

it("derives requested outputs from the current task, excluding source dimensions, master and quoted prose",()=>{
  expect(deliveryRequest("把方图适配成横幅，主标题「小红书竖版，春日版」，副标题：春风  又至。"))
    .toMatchObject({requested:true,sizes:["landscape"],copy:{title:"小红书竖版，春日版",subtitle:"春风  又至"}});
  expect(deliveryRequest("用选中的图做多尺寸排版。母稿方形画册，做小红书竖版和横幅。请勿重新生图。"))
    .toMatchObject({requested:true,layout:"square",sizes:["portrait","landscape"]});
  expect(deliveryRequest("做 1:1、3:4、16:9 三种渠道图。母稿左右编排。"))
    .toMatchObject({requested:true,layout:"editorial",sizes:["square","portrait","landscape"]});
  const goal=deliveryRequest("需要方图 square 1080×1080、竖版 portrait 1080×1440、横幅 landscape 1920×1080。母稿左文右图。主标题「茶席」，眉题「TEA  01」。");
  expect(goal).toMatchObject({requested:true,layout:"editorial",sizes:["square","portrait","landscape"]});
  const plan={sourceId:image.id,layout:"editorial" as const,title:"模型给的标题",sizes:goal.sizes};
  const compile=(proposal:typeof plan)=>compileDelivery(proposal,goal,image.id,new Set([image.id]),[]);
  expect(compile(plan)).toMatchObject({title:"茶席",kicker:"TEA  01"});
  expect(compile({...plan,sizes:["portrait","square"]})).toBeUndefined();
  expect(compile({...plan,sourceId:other.id})).toBeUndefined();
  expect(compileDelivery(plan,goal,image.id,new Set([image.id]),["茶席"])).toBeUndefined();
});
