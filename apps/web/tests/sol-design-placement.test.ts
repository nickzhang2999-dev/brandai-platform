import { expect,it } from "vitest";
import { selectedLayerFacts } from "../src/lib/sol-canvas-layer";
import { emptyOwnedDocument, parseOwnedDocument,serializeOwnedDocument } from "../src/lib/owned-canvas-model";
import { checkSolDetailPage, placeSolDesign, SolCanvasCommand, solDetailFrameId } from "../src/components/owned-canvas/sol-design-placement";
const hash="a".repeat(64), target={shapeId:"shape:original",assetSha256:hash};
const row={id:"spb_"+"b".repeat(64),target};
const doc=emptyOwnedDocument();
doc.items.push({id:target.shapeId,kind:"image",assetId:"source",assetSha256:hash,url:"/api/workspaces/ws/assets/source/raw",
  parentId:doc.pageId,x:0,y:0,w:100,h:100,rotation:0,opacity:1});
const image={assetId:"output",assetSha256:hash,versionId:"v1",url:"/api/workspaces/ws/assets/output/raw",height:300,width:500,mimeType:"image/png"};
it("saves separate editable images and headings, restores them, preserves manual changes on replay",()=>{
  const input=SolCanvasCommand.parse({kind:"detail",modules:[{title:"产品",image},{title:"规格",image}]});
  const initial=placeSolDesign(doc,"ws",row,input);
  const changed=initial.items.find(i=>i.kind==="text")!;
  changed.text="修改后的标题";
  const restored=parseOwnedDocument(serializeOwnedDocument(initial));
  expect(restored.warnings).toEqual([]);
  expect(restored.items.filter(i=>i.frameId)).toHaveLength(4);
  expect(restored.items.find(i=>i.id===changed.id)?.text).toBe("修改后的标题");
  expect(placeSolDesign(restored,"ws",row,input)).toBe(restored);
  expect(()=>placeSolDesign(doc,"other",row,input)).toThrow();
});
it("repairs missing archived parts after reopening without replacing manual edits", () => {
  const second = { ...image, assetId: "module2", assetSha256: "c".repeat(64), versionId: "v2", url: "/api/workspaces/ws/assets/module2/raw" };
  const input = SolCanvasCommand.parse({ kind: "detail", modules: [{ title: "产品", image }, { title: "规格", image: second }] });
  const initial = placeSolDesign(doc, "ws", row, input);
  const frame = solDetailFrameId(row.id);
  const omitted = new Set([frame + "_title_1", frame + "_image_1"]);
  const edited = {
    ...initial,
    items: initial.items.filter(item => !omitted.has(item.id)).map(item => {
      if (item.id === frame + "_title_0") return { ...item, text: "修改后的标题" };
      if (item.id === frame + "_image_0") return { ...item, assetId: "replacement", url: "/api/workspaces/ws/assets/replacement/raw" };
      return item;
    }),
  };
  const reopened = parseOwnedDocument(serializeOwnedDocument(edited));
  expect(checkSolDetailPage(reopened, row.id, 2)).toEqual({ missing: ["第 2 个模块标题", "第 2 个模块图片"], blocked: [] });
  const recovered = placeSolDesign(reopened, "ws", row, input);
  expect(recovered.items.filter(item => !omitted.has(item.id))).toEqual(reopened.items);
  expect(recovered.items.find(item => item.id === frame + "_image_1")).toMatchObject({
    assetId: second.assetId, assetSha256: second.assetSha256, versionId: second.versionId, url: second.url,
  });
  const saved = parseOwnedDocument(serializeOwnedDocument(recovered));
  expect(checkSolDetailPage(saved, row.id, 2)).toEqual({ missing: [], blocked: [] });
  expect(saved.source.novartSolDetailPages).toEqual([row.id]);
  expect(placeSolDesign(saved, "ws", row, input)).toBe(saved);
  expect(() => placeSolDesign(reopened, "other", row, input)).toThrow("当前品牌");
  // A whole frame deletion must not make a historical placement marker a no-op.
  const cleared = { ...saved, items: saved.items.filter(item => item.id !== frame && item.frameId !== frame) };
  expect(checkSolDetailPage(cleared, row.id, 2)?.missing).toHaveLength(5);
  expect(checkSolDetailPage(placeSolDesign(cleared, "ws", row, input), row.id, 2)).toEqual({ missing: [], blocked: [] });
});

it("reports modules with no visible intersection and permits ordinary frame cropping", () => {
  const input = SolCanvasCommand.parse({ kind: "detail", modules: [{ title: "产品", image }] });
  const initial = placeSolDesign(doc, "ws", row, input);
  const frameId = solDetailFrameId(row.id), imageId = frameId + "_image_0";
  const frame = initial.items.find(item => item.id === frameId)!;
  const move = (x: number) => ({ ...initial, items: initial.items.map(item => item.id === imageId ? { ...item, x } : item) });
  expect(checkSolDetailPage(move(frame.x + frame.w - 1), row.id, 1)).toEqual({ missing: [], blocked: [] });
  expect(checkSolDetailPage(move(frame.x + frame.w), row.id, 1)).toEqual({ missing: [], blocked: ["第 1 个模块图片在详情页画框外"] });
  const rotate = (offset: number) => ({
    ...initial,
    items: move(frame.x + frame.w + offset).items.map(item => item.id === frameId || item.frameId === frameId
      ? { ...item, x: frame.x - (item.y - frame.y), y: frame.y + (item.x - frame.x), rotation: Math.PI / 2 }
      : item),
  });
  expect(checkSolDetailPage(rotate(-1), row.id, 1)?.blocked).toEqual([]);
  expect(checkSolDetailPage(rotate(0), row.id, 1)?.blocked).toEqual(["第 1 个模块图片在详情页画框外"]);
  const hidden = { ...initial, items: initial.items.map(item => item.id === imageId ? { ...item, hidden: true } : item) };
  expect(checkSolDetailPage(hidden, row.id, 1)?.blocked).toEqual(["第 1 个模块图片已隐藏"]);
  const detached = { ...initial, items: initial.items.map(item => item.id === imageId ? { ...item, frameId: undefined } : item) };
  expect(checkSolDetailPage(detached, row.id, 1)?.blocked).toEqual(["第 1 个模块图片在详情页画框外"]);
});

it("observes the matched module and aligns just its editable title, including after reopen", () => {
  const modules = [{title:"第一屏", image}, {title:"第二屏", image}];
  const page = placeSolDesign(doc, "ws", row, SolCanvasCommand.parse({kind:"detail",modules}));
  const id = solDetailFrameId(row.id);
  const photo = {shapeId:id+"_image_1",assetSha256:hash};
  const titleId = id+"_title_1";
  expect(selectedLayerFacts(page,photo)).toMatchObject({angleDegrees:0,opacity:1,moduleTitle:{alignment:"left"}});
  const command = SolCanvasCommand.parse({kind:"layer",change:{kind:"module-title-align",value:"center"}});
  const result = placeSolDesign(page, "ws", {...row,target:photo}, command);
  const reopened = parseOwnedDocument(serializeOwnedDocument(result));
  expect(selectedLayerFacts(reopened,photo)?.moduleTitle?.alignment).toBe("center");
  expect(reopened.items.find(i=>i.id===titleId)?.text).toBe("第二屏");
  expect(result.items.filter(i=>i.id!==titleId)).toEqual(page.items.filter(i=>i.id!==titleId));
  const locked = {...page,items:page.items.map(i=>i.id===titleId?{...i,locked:true}:i)};
  const rename = SolCanvasCommand.parse({kind:"layer",change:{kind:"module-title-text",value:"材料说明"}});
  const renamed = placeSolDesign(page,"ws",{...row,target:photo},rename);
  expect(parseOwnedDocument(serializeOwnedDocument(renamed)).items.find(i=>i.id===titleId)?.text).toBe("材料说明");
  expect(renamed.items.filter(i=>i.id!==titleId)).toEqual(page.items.filter(i=>i.id!==titleId));
  expect(()=>placeSolDesign(locked,"ws",{...row,target:photo},rename)).toThrow("没有可编辑");
  expect(selectedLayerFacts(locked,photo)?.moduleTitle).toBeUndefined();
  expect(()=>placeSolDesign(locked,"ws",{...row,target:photo},command)).toThrow("没有可编辑");
  expect(()=>placeSolDesign(page,"ws",row,command)).toThrow("没有可编辑");
  expect(selectedLayerFacts(page,{...photo,assetSha256:"c".repeat(64)})).toBeUndefined();
});

it("straightens one image around its centre and can replay the approved angle without drift", () => {
  const tilted = { ...doc.items[0]!, x: 11, y: -40, w: 80, h: 140, rotation: Math.PI / 2 };
  const sibling = { ...doc.items[0]!, id: "shape:second" };
  const original = { ...doc, items: [tilted, sibling] };
  const command = SolCanvasCommand.parse({kind:"layer", change:{kind:"rotation", value:0}});
  const fixed = placeSolDesign(original, "ws", row, command);
  expect(fixed.items[0]!.x).toBeCloseTo(-99);
  expect(fixed.items[0]!.y).toBeCloseTo(-70);
  expect(fixed.items[0]!.rotation).toBe(0);
  expect(fixed.items[1]).toBe(sibling);
  expect(original.items[0]).toBe(tilted);
  expect(placeSolDesign(fixed, "ws", row, command)).toBe(fixed);
  expect(() => SolCanvasCommand.parse({kind:"layer", change:{kind:"rotation", value:181}})).toThrow();
});

it("applies only the approved layer property to the selected asset and honours inherited locks",()=>{
  const command=SolCanvasCommand.parse({kind:"layer",change:{kind:"opacity",value:.5}});
  expect(placeSolDesign(doc,"ws",row,command).items[0]).toEqual({...doc.items[0],opacity:.5});
  expect(doc.items[0]?.opacity).toBe(1);
  expect(()=>placeSolDesign(doc,"ws",{...row,target:{...target,assetSha256:"b".repeat(64)}},command)).toThrow();
  const frame={...doc.items[0]!,id:"shape:holder",kind:"frame" as const,locked:true};
  expect(()=>placeSolDesign({...doc,items:[frame,{...doc.items[0]!,frameId:frame.id}]},"ws",row,command)).toThrow();
});

it("places an independent product in frame coordinates, preserving its aspect ratio, pixels and neighbours", async()=>{
  const frame={...doc.items[0]!,kind:"frame" as const,id:"shape:holder",x:300,y:100,w:800,h:600};
  const product={...doc.items[0]!,frameId:frame.id,w:200,h:100,x:320,y:160};
  const source={...doc,items:[frame,product]};
  const {encodeOwnedCanvas}=await import("../src/lib/owned-canvas-codec");
  const {savedLayerFacts}=await import("../src/lib/sol-saved-layer");
  const tilted = {...source, items:[frame,{...product,rotation:Math.PI / 10}]};
  const savedTilt = await encodeOwnedCanvas(tilted);
  expect(await savedLayerFacts(savedTilt,target)).toMatchObject({angleDegrees:18});
  expect(await savedLayerFacts(savedTilt,{...target,assetSha256:"f".repeat(64)})).toBeUndefined();
  const observed=await savedLayerFacts(await encodeOwnedCanvas(source),target);
  expect(observed?.frameLayout).toMatchObject({left:.025,top:.1,width:.25});
  const command=SolCanvasCommand.parse({kind:"layer",change:{kind:"frame-layout",left:.55,top:.2,width:.4}});
  const placed=placeSolDesign(source,"ws",row,command);
  const reopened=parseOwnedDocument(serializeOwnedDocument(placed));
  expect(reopened.items.find(item=>item.id===product.id)).toMatchObject({x:740,y:220,w:320,h:160,assetSha256:hash});
  expect(placed.items[0]).toBe(frame);
  expect(placeSolDesign(placed,"ws",row,command)).toBe(placed);
  for(const alternative of [{...product,rotation:.1},{...product,groupId:"g"},{...product,frameId:undefined}]){
    expect(()=>placeSolDesign({...source,items:[frame,alternative]},"ws",row,command)).toThrow();
  }
  expect(()=>placeSolDesign(source,"ws",row,{kind:"layer",change:{kind:"frame-layout",left:.9,top:0,width:.4}})).toThrow();
});
