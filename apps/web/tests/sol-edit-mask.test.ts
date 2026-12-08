import { expect, it } from "vitest";
import sharp from "sharp";
import { SolEditRegion } from "@brandai/contracts";
import { rasterizeSolEditMask, resolveSolEditLocation } from "../src/lib/sol-edit-mask";

const region=SolEditRegion.options[0].parse({status:"located",description:"替换主体周围的背景",
  editable:[[[0,0],[1000,0],[1000,1000],[0,1000]]],
  protected:[[[250,200],[750,200],[750,800],[250,800]]],
});
const source={width:160,height:96,versionId:"archive",sourceSha256:"b".repeat(64)};

it("converts vision geometry at source resolution and cuts the protected product out of the editable background",async()=>{
  const rendered=await rasterizeSolEditMask(region,source);
  expect(rendered?.summary.status).toBe("located");
  if(!rendered)throw Error("mask missing");
  const image=sharp(Buffer.from(rendered.mask.split(",")[1]!,"base64"));
  const {data,info}=await image.greyscale().raw().toBuffer({resolveWithObject:true});
  expect(info).toMatchObject({width:160,height:96,channels:1});
  expect(data[10*160+10]).toBe(255);
  expect(data[48*160+80]).toBe(0);
  expect(rendered.summary.editablePixels+rendered.summary.protectedPixels).toBe(160*96);
  expect((await rasterizeSolEditMask(region,source))?.maskSha256).toBe(rendered.maskSha256);
});

it("preserves the same raster when rounded boundary vertices repeat",async()=>{
  const clean=await rasterizeSolEditMask(region,{width:1280,height:720});
  const repeated=SolEditRegion.options[0].parse({...region,editable:[[[0,0],[1000,0],[1000,0],[1000,1000],[0,1000]]]});
  const mask=await rasterizeSolEditMask(repeated,{width:1280,height:720});
  expect(clean?.maskSha256).toBeTruthy();
  expect(mask).toEqual(clean);
});

it.each([
  {name:"local recolour",editable:[[[100,100],[300,100],[300,550],[100,550]]],inside:[32,25]},
  {name:"element replacement",editable:[[[600,100],[900,120],[750,650]]],inside:[120,28]},
])("limits $name to its own polygon",async ({editable,inside})=>{
  const input=SolEditRegion.options[0].parse({...region,editable,protected:[[[0,800],[1000,800],[1000,1000],[0,1000]]]});
  const rendered=await rasterizeSolEditMask(input,source);
  if(!rendered)throw Error("mask missing");
  const bitmap=await sharp(Buffer.from(rendered.mask.split(",")[1]!,"base64")).greyscale().raw().toBuffer();
  expect(bitmap[inside[1]!*source.width+inside[0]!]).toBe(255);
  expect(bitmap[90*source.width+80]).toBe(0);
});

it.each([
  {editable:[[[0,0],[1000,1000],[1000,0],[100,1000]]]}, // self intersection
  {editable:[[[200,200],[300,200],[400,200]]]}, // collinear
  {editable:[[[300,300],[400,300],[400,400],[300,400]]]}, // fully within protection
])("keeps ambiguous geometry out of the edit pipeline",async ({editable})=>{
  const location=await resolveSolEditLocation(source,{...region,editable});
  expect(location).toMatchObject({sourceSha256:source.sourceSha256,versionId:source.versionId,
    summary:{status:"uncertain"}});
  expect(location).not.toHaveProperty("maskSha256");
});
