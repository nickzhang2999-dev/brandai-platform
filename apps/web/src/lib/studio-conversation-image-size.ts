import sharp from "sharp";
import { StudioConversationPixels } from "@brandai/contracts";
import { artifactDeadline, inspectArtifactImage } from "./studio-generation-artifacts-image";

/** Exact dimensions are an output guarantee. This is deterministic resampling
 * and padding, never an AI detail-enhancement claim or a second paid call. */
export async function sizeStudioConversationImage(body: Buffer, requested: unknown, signal: AbortSignal) {
  const size = StudioConversationPixels.parse(requested);
  const provider = await inspectArtifactImage(body, signal);
  if (provider.width === size.width && provider.height === size.height) return { body, providerSize: { width: provider.width, height: provider.height }, requestedSize: size, resized: false };
  // A rounded model aspect (e.g. 1279×720 for 1280×720) must not manufacture
  // a transparent seam. Bound both the destination gap and relative stretch.
  // Larger mismatches still preserve the complete composition with padding.
  const crossX = size.width * provider.height, crossY = size.height * provider.width;
  const delta = Math.abs(crossX - crossY);
  const align = delta > 0 && delta * 500 <= Math.max(crossX, crossY)
    && delta <= (crossX > crossY ? provider.height : provider.width);
  const image = sharp(body, { limitInputPixels: 40_000_000, failOn: "warning" }).rotate()
    .resize(size.width, size.height, { fit: align ? "fill" : "contain", background: { r: 255, g: 255, b: 255, alpha: 0 }, kernel: "lanczos3" }).png();
  const abort = () => image.destroy(); signal.addEventListener("abort", abort, { once: true });
  try {
    const resized = await artifactDeadline(image.toBuffer(), signal);
    const actual = await inspectArtifactImage(resized, signal);
    if (actual.width !== size.width || actual.height !== size.height) throw new Error("Output dimensions do not match accepted request");
    return { body: resized, providerSize: { width: provider.width, height: provider.height }, requestedSize: size, resized: true,
      method: align ? "rounding-alignment" : "deterministic-contain" };
  } finally { signal.removeEventListener("abort", abort); image.destroy(); }
}
