import { describe, expect, it } from "vitest";
import { emptyOwnedDocument, type OwnedCanvasItem as Item } from "../src/lib/owned-canvas-model";
import { masterSources, composeMaster, type MasterLayout } from "../src/lib/owned-master";
import { composeMasterChannels, planVariantText, readOwnedVariants, syncVariantText, variantSizes } from "../src/lib/owned-canvas-variants";
import { encodeOwnedCanvas, decodeOwnedCanvas } from "../src/lib/owned-canvas-codec";

const base = emptyOwnedDocument();
const layers: Item[] = Array.from({length:4}, (_, i) => ({
  id: "shape:src" + i, kind:"image", groupId:"group:layers", x:3, y:6, w:600,h:600, rotation:0, opacity:1,
  assetId:"file" + i, assetSha256:"b".repeat(64), imageNumber:i+1, parentId:base.pageId,
  url:"/api/workspaces/team/assets/file" + i + "/raw",
}));
const doc = { ...base, items:layers };
const copy = {title:"高山茶", kicker:"绿茶", subtitle:"清明前采摘"};
const make = (key:MasterLayout, title=copy.title) => composeMaster(doc,"shape:src1",key,{...copy,title},"team",(t,s)=>s*t.length);
describe("editable master", () => {
  it.each(["square","poster","editorial"] as const)("preserves originals, ordered layers and native text after reload in %s", async key => {
    const before=JSON.stringify(doc), master=make(key);
    const next=await decodeOwnedCanvas(await encodeOwnedCanvas(master.doc));
    const children=next.items.filter(i=>i.frameId===master.frameId);
    expect(children.filter(i=>i.kind==="image").map(i=>i.assetId)).toEqual(layers.map(i=>i.assetId));
    expect(children.filter(i=>i.kind==="text").map(i=>i.text)).toEqual([copy.kicker,copy.title,copy.subtitle]);
    expect(JSON.stringify(doc)).toBe(before);
    expect(next.items.slice(0,4).map(i=>i.id)).toEqual(layers.map(i=>i.id));
  });
  it("refuses unapproved substitutions or silently omitted lines", () => {
    expect(()=>make("square"," ")).toThrow(/主标题/);
    expect(()=>make("poster","长".repeat(45))).toThrow(/过长/);
    expect(()=>make("square","标题\n其他")).toThrow(/行数/);
    expect(()=>masterSources(doc,"shape:src1","other")).toThrow(/归档/);
  });
  it.each([{hidden:true},{locked:true},{rotation:0.4},{x:8},{url:"https://example.invalid/"},{assetSha256:"?"}])("never promotes a partially protected or mismatched group %j",change=>{
    expect(()=>masterSources({...doc,items:layers.map((i,n)=>n?i:{...i,...change})},"shape:src1","team")).toThrow(/归档|摘要无效/);
  });
  it("reflows a new draft without flattening the images and relinks the copy after reload",async()=>{
    const original=make("editorial");
    const {doc,frameId}=await composeMasterChannels(original,"shape:src1",copy,"team",(t,s)=>s*t.length);
    const loaded=await decodeOwnedCanvas(await encodeOwnedCanvas(doc)), variants=readOwnedVariants(loaded);
    expect(variants).toHaveLength(3);
    for(const {size,frame,texts} of variants){
      const {w,h}=variantSizes[size];
      expect(loaded.items.find(i=>i.id===frame)).toMatchObject({w,h});
      const images=loaded.items.filter(i=>i.frameId===frame && i.kind==="image");
      expect(images).toHaveLength(4);
      expect(images[0]?.w).toBe(size==="square"?744:1080);
      expect(texts).toHaveLength(3);
    }
    const changed={...loaded,items:loaded.items.map(i=>i.frameId===frameId && i.text===copy.title?{...i,text:"春茶"}:i)};
    const plan=await planVariantText(changed,frameId,variants.map(v=>v.frame));
    expect(plan.changes).toHaveLength(3);
    const synced=await syncVariantText(changed,frameId,plan.changes);
    expect(synced.items.filter(i=>i.text==="春茶")).toHaveLength(4);
  });
  it("does not expose clipped content",()=>{
    const frame:Item={kind:"frame",id:"shape:frame",w:599,h:600,x:3,y:6,rotation:0,opacity:1};
    expect(()=>masterSources({...doc,items:[frame,...layers.map(i=>({...i,frameId:frame.id}))]},"shape:src1","team")).toThrow(/裁切/);
  });
  it.each(["paper","forest","minimal"] as const)("keeps the %s suite legible and together when copy is edited",async style=>{
    const words={title:"绿意入室",kicker:"SPRING EDIT",subtitle:"春日限定 · 藤枝扩香",style};
    const measure=(value:string,size:number)=>size*value.length;
    const base=composeMaster(doc,"shape:src1","editorial",words,"team",measure);
    const suite=await composeMasterChannels(base,"shape:src1",words,"team",measure);
    const saved=await decodeOwnedCanvas(await encodeOwnedCanvas(suite.doc));
    const frames=saved.items.filter(i=>i.kind==="frame");
    expect(frames).toHaveLength(4);
    expect(new Set(frames.map(f=>f.fill)).size).toBe(1);
    for(const f of frames) {
      const children=saved.items.filter(i=>i.frameId===f.id), texts=children.filter(i=>i.kind==="text");
      expect(texts.map(i=>i.text)).toEqual([words.kicker,words.title,words.subtitle]);
      const heading=texts[1]!, subtitle=texts[2]!;
      expect(heading.fontFamily).toBe(style==="minimal"?"sans":"serif");
      expect(heading.fontSize).toBeGreaterThanOrEqual(80);
      expect(subtitle.fontSize).toBeGreaterThanOrEqual(30);
      expect(subtitle.y-heading.y-heading.h).toBeGreaterThan(0);
      expect(subtitle.y-heading.y-heading.h).toBeLessThan(32);
      for(const t of texts) {
        expect(t.y).toBeGreaterThanOrEqual(f.y);
        expect(t.y+t.h).toBeLessThanOrEqual(f.y+f.h);
      }
    }
  });
  it("collapses optional lines and sizes tracked text including manual line breaks",()=>{
    const centered=composeMaster(doc,"shape:src1","editorial",{kicker:"",title:"山谷\n初春",subtitle:""},"team",(v,s)=>s*v.length);
    const heading=centered.doc.items.find(i=>i.kind==="text")!;
    const frame=centered.doc.items.find(i=>i.kind==="frame")!;
    expect(heading.y+heading.h/2).toBeCloseTo(frame.y+frame.h/2+16,0);
    const narrow=make("editorial","茶叶茶叶茶").doc.items.find(i=>i.text==="茶叶茶叶茶")!;
    expect((narrow.fontSize!+narrow.letterSpacing!)*5).toBeLessThanOrEqual(narrow.w);
  });
});
