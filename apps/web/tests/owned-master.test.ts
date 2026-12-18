import { describe, expect, it } from "vitest";
import { emptyOwnedDocument, type OwnedCanvasItem as Item } from "../src/lib/owned-canvas-model";
import { masterSources, composeMaster, type MasterLayout } from "../src/lib/owned-master";
import { composeMasterChannels, planVariantText, readOwnedVariants, syncVariantText, variantSizes } from "../src/lib/owned-canvas-variants";
import { encodeOwnedCanvas, decodeOwnedCanvas } from "../src/lib/owned-canvas-codec";
import { centerForeground, foregroundCoverage } from "../src/lib/owned-master-foreground";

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
  it("copies only the chosen foreground into all four frames while preserving the photo stack, transforms, and text",async()=>{
    const scene={...doc,items:layers.map(i=>({...i,crop:{x:.25,y:0,w:.5,h:1},flipX:true}))};
    const before=JSON.stringify(scene), values={...copy,foregroundId:"shape:src2",style:"forest" as const};
    const measure=(t:string,s:number)=>s*t.length;
    const draft=composeMaster(scene,"shape:src0","editorial",values,"team",measure);
    expect(draft.sourceCount).toBe(1);
    const full=await composeMasterChannels(draft,"shape:src0",values,"team",measure);
    const loaded=await decodeOwnedCanvas(await encodeOwnedCanvas(full.doc));
    const frames=loaded.items.filter(i=>i.kind==="frame");
    expect(frames).toHaveLength(4);
    for(const frame of frames) {
      expect(frame.fill).toBe("#153931");
      const children=loaded.items.filter(i=>i.frameId===frame.id), product=children.filter(i=>i.kind==="image");
      expect(children[0]).toMatchObject({kind:"shape",shape:"rect",fill:"#e6dfce",strokeWidth:0});
      expect(product).toHaveLength(1);
      expect(product[0]).toMatchObject({assetId:"file2",crop:scene.items[2]!.crop,flipX:true,sourceShapeId:"shape:src2"});
      expect(product[0]?.groupId).toBeUndefined();
      expect(children.filter(i=>i.kind==="text").map(i=>i.text)).toEqual([copy.kicker,copy.title,copy.subtitle]);
    }
    expect(JSON.stringify(scene)).toBe(before);
    expect(loaded.items.slice(0,4).map(i=>i.assetId)).toEqual(layers.map(i=>i.assetId));
  });
  it("rejects a missing, foreign or partly protected stack rather than silently switching layers",()=>{
    const standalone={...layers[3]!,id:"shape:unrelated",groupId:undefined,imageNumber:5};
    const compose=(foregroundId:string,items=[...layers,standalone])=>composeMaster({...base,items},"shape:src0","poster",
      {...copy,foregroundId},"team",(v,s)=>s*v.length);
    expect(()=>compose("")).toThrow(/前景/);
    expect(()=>compose(standalone.id)).toThrow(/前景/);
    expect(()=>compose("shape:src4")).toThrow(/前景/);
    expect(()=>compose("shape:src1",layers.map((i,n)=>n===1?{...i,opacity:.4}:i))).toThrow(/前景/);
    expect(()=>compose("shape:src1",layers.map((i,n)=>n===3?{...i,locked:true}:i))).toThrow(/归档/);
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

describe("independent product transparency checks",()=>{
  const inspect=(alpha:(x:number,y:number)=>number)=>{
    const width=100,height=80,data=new Uint8ClampedArray(width*height*4);
    for(let y=0;y<height;y++)for(let x=0;x<width;x++)data[(y*width+x)*4+3]=alpha(x,y);
    return foregroundCoverage({width,height,data});
  };
  it("measures the visible span, ignoring the faint halo, and warns about edge contact",()=>{
    expect(inspect((x,y)=>x>=25&&x<75&&y>=10&&y<70?255:8)).toEqual({width:.5,height:.75,touchesEdge:false,dx:0,dy:0});
    expect(inspect((x,y)=>x>=25&&x<75&&y<70?255:0).touchesEdge).toBe(true);
  });
  it("centres the opaque contour without resizing it and respects prior crop, reflections and soft shadows",()=>{
    const profile=inspect((x,y)=>x>=35&&x<85&&y>=20&&y<60?255:0);
    expect(profile.dx).toBeCloseTo(-.1);
    const original={...layers[0]!,x:0,y:0,w:500,h:800,crop:{x:.25,y:0,w:.5,h:1}};
    const moved=centerForeground(original,profile);
    expect(moved).toMatchObject({x:0,y:0,w:400,h:800,crop:{x:.3,y:0,w:.4,h:1}});
    expect(moved.w/moved.crop!.w).toBe(original.w/original.crop.w);
    expect(centerForeground({...original,flipX:true},profile).x).toBeCloseTo(100);
    const shadow=inspect((x,y)=>x>=35&&x<85&&y>=20&&y<60?255:x===2?60:0);
    expect(centerForeground(original,shadow)).toBe(original);
  });
  it("rejects solid photographs, opaque edge plates with a hole, near-empty cutouts, shadows and tiny details",()=>{
    expect(()=>inspect(()=>255)).toThrow(/背景/);
    expect(()=>inspect((x,y)=>x<10||y<5||x>80||y>70?255:0)).toThrow(/背景/);
    expect(()=>inspect(()=>1)).toThrow(/过少/);
    expect(()=>inspect((x,y)=>x<65&&y>40?100:0)).toThrow(/过少/);
    expect(()=>inspect((x,y)=>x<5&&y<15?255:0)).toThrow(/过少/);
  });
});
