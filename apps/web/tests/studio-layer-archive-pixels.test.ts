import {crc32, deflateSync} from "node:zlib";
import {describe, expect, it, vi} from "vitest";
vi.mock("../src/lib/api",()=>import("../src/lib/api-exception"));
import {requireStudioLayerPixelProtection} from "../src/lib/studio-image-tool-alpha";

// Encode straight channel samples, including nonzero hidden RGB; no premultiplication.
function rgba(samples:number[],width=3,depth=8,channels=4,animation=false) {
  const chunk=(type:string,body:Buffer)=>{
    const bytes=Buffer.alloc(12+body.length);
    bytes.writeUInt32BE(body.length); bytes.write(type,4); body.copy(bytes,8);
    bytes.writeUInt32BE(crc32(bytes.subarray(4,-4)),bytes.length-4);
    return bytes;
  };
  const header=Buffer.alloc(13);header.writeUInt32BE(width);header.writeUInt32BE(1,4);
  header[8]=depth;header[9]=channels===4?6:2;
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk("IHDR",header),
    ...(animation?[chunk("acTL",Buffer.from([0,0,0,2,0,0,0,0]))]:[]),
    chunk("IDAT",deflateSync(Buffer.from([0,...samples]))),chunk("IEND",Buffer.alloc(0))]);
}
const samples=[71,82,93,0, 31,32,33,105, 24,25,26,255];
const compare=(candidate:Buffer)=>requireStudioLayerPixelProtection(rgba(samples),candidate,3,1,new AbortController().signal);
describe("archived layer pixel verification on the actual PNG",()=>{
  it("preserves fractional alpha and hidden RGB while accepting visible recolouring",async()=>{
    await expect(compare(rgba([71,82,93,0, 44,45,79,105, 92,10,10,255]))).resolves.toBeUndefined();
  });
  it.each([[0,70],[1,81],[2,92],[3,1],[7,104],[11,254]])("rejects protected sample %s changed by one unit",async(index,value)=>{
    const changed=[...samples];changed[index]=value;
    await expect(compare(rgba(changed))).rejects.toMatchObject({status:422});
  });
  it("requires a decodable, unscaled, 8-bit RGBA PNG",async()=>{
    const brokenCrc=rgba(samples);brokenCrc[32]^=1;
    for (const invalid of [rgba(samples.slice(0,8),2),rgba(samples.slice(0,9),3,8,3),rgba(samples.flatMap(v=>[v,v]),3,16),
      rgba(samples).subarray(0,38),rgba(samples).subarray(0,-12),brokenCrc,rgba(samples,3,8,4,true)])
      await expect(compare(invalid)).rejects.toMatchObject({status:422});
  });
});
