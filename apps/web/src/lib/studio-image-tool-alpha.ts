import sharp from "sharp";
import {crc32} from "node:zlib";
import { ApiException } from "./api";
import { artifactDeadline, STUDIO_ARTIFACT_MAX_BYTES } from "./studio-generation-artifacts-image";
import { STUDIO_IMAGE_TOOL_MAX_PIXELS } from "@brandai/contracts";

/** Check before any contain/padding and again after final composition. Neither
 * a white backdrop nor a uniformly translucent rectangle counts as removal.
 * This is only a file-integrity gate, not semantic cutout quality acceptance. */
export async function requireStudioTransparentForeground(body: Buffer, signal: AbortSignal) {
  signal.throwIfAborted();
  if (!body.length || body.length > STUDIO_ARTIFACT_MAX_BYTES) throw new ApiException(422, "去背景输出超过文件上限，原图仍保留。");
  const image = sharp(body, { limitInputPixels: STUDIO_IMAGE_TOOL_MAX_PIXELS, failOn: "warning" });
  const abort = () => image.destroy(); signal.addEventListener("abort", abort, { once: true });
  try {
    const meta = await artifactDeadline(image.metadata(), signal);
    if (meta.format !== "png" || !meta.hasAlpha || (meta.pages ?? 1) !== 1) throw new ApiException(422, "去背景服务未返回真实透明 PNG，原图仍保留。");
    const stats = await artifactDeadline(image.stats(), signal), alpha = stats.channels.at(-1);
    if (!alpha || alpha.min !== 0 || alpha.max <= 0) throw new ApiException(422, "去背景结果没有透明背景或前景已经丢失，未发布图片。");
    signal.throwIfAborted();
  } finally { signal.removeEventListener("abort", abort); image.destroy(); }
}

/** Compare the actual published samples, including RGB hidden underneath zero alpha. */
export async function requireStudioLayerPixelProtection(source:Buffer, output:Buffer, width:number, height:number, signal:AbortSignal) {
  const invalid = () => new ApiException(422, "修改稿未保留原图层尺寸、透明度或透明区域像素，请查看原图层。");
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 ||
    width * height > STUDIO_IMAGE_TOOL_MAX_PIXELS) throw invalid();
  const decode = async (body:Buffer) => {
    signal.throwIfAborted();
    if (body.length < 33 || body.length > STUDIO_ARTIFACT_MAX_BYTES ||
      !body.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])) || body.readUInt32BE(8) !== 13 ||
      body.toString("ascii",12,16) !== "IHDR" || body.readUInt32BE(16) !== width || body.readUInt32BE(20) !== height ||
      body[24] !== 8 || body[25] !== 6) throw invalid();
    // PNG decoders may display only frame zero of an APNG while browsers animate it.
    let end=8, ended=false;
    while (end+12<=body.length) {
      const type=body.toString("ascii",end+4,end+8);
      const chunkStart=end+4;
      end+=12+body.readUInt32BE(end);
      if (end>body.length || crc32(body.subarray(chunkStart,end-4))!==body.readUInt32BE(end-4) ||
        type==="acTL" || type==="fcTL" || type==="fdAT") throw invalid();
      if (type==="IEND") { ended=end-chunkStart===8; break; }
    }
    if (!ended || end!==body.length) throw invalid();
    const png = sharp(body, {limitInputPixels:STUDIO_IMAGE_TOOL_MAX_PIXELS, failOn:"warning", ignoreIcc:true});
    const abort = () => png.destroy();
    signal.addEventListener("abort",abort,{once:true});
    try {
      const meta = await artifactDeadline(png.metadata(),signal);
      if ((meta.pages ?? 1) !== 1 || (meta.orientation ?? 1) !== 1) throw invalid();
      const {data,info} = await artifactDeadline(png.raw().toBuffer({resolveWithObject:true}),signal);
      if (info.channels !== 4 || info.width !== width || info.height !== height || data.length !== width*height*4) throw invalid();
      return data;
    } catch { signal.throwIfAborted(); throw invalid(); }
    finally { signal.removeEventListener("abort",abort); png.destroy(); }
  };
  const before=await decode(source), after=await decode(output);
  for (let i=0;i<before.length;i+=4) {
    const alpha=before[i+3];
    if (alpha !== after[i+3] || (alpha === 0 &&
      (before[i] !== after[i] || before[i+1] !== after[i+1] || before[i+2] !== after[i+2]))) throw invalid();
  }
  signal.throwIfAborted();
}
