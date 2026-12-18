import type { OwnedCanvasItem } from "./owned-canvas-model";

/** Screen out empty masks, solid backplates, isolated wisps and small fragments.
 * Alpha cannot identify a product. The user still checks the selected layer. */
export function foregroundCoverage({ width, height, data }: Pick<ImageData, "width" | "height" | "data">) {
  let visible = 0, clear = 0, clearEdge = 0, left = width, right = -1, top = height, bottom = -1;
  let marginX = width, marginY = height;
  for (let y = 0; y < height; y++) {
    for (let x = 0, i = y * width * 4 + 3; x < width; x++, i += 4) {
      const alpha = data[i]!;
      if (alpha <= 12) {
        clear++;
        if (!x || !y || x === width - 1 || y === height - 1) clearEdge++;
      }
      // Keep soft edges and shadows when estimating expendable padding.
      if (alpha >= 32) {
        marginX = Math.min(marginX, x, width - x - 1);
        marginY = Math.min(marginY, y, height - y - 1);
      }
      if (alpha < 128) continue;
      visible++;
      left = Math.min(left, x); right = Math.max(right, x);
      top = Math.min(top, y); bottom = y;
    }
  }
  const w = (right - left + 1) / width, h = (bottom - top + 1) / height;
  if (!visible || visible < width * height * .01 || Math.min(w, h) < .08)
    throw new Error("这层可见内容过少，可能只有投影或配件。请换一层或保留完整图片组。");
  if (clear < width * height * .02 || clearEdge < 2 * (width + height - 2) * .25)
    throw new Error("这层的背景仍有大面积像素。请另选透明前景或保留完整图片组。");
  const shift = (from: number, to: number, margin: number, pixels: number) => {
    const target = (pixels - from - to - 1) / (2 * pixels);
    const room = Math.max(0, (margin - 2) / pixels - .02);
    return Math.sign(target) * Math.min(room, Math.abs(target));
  };
  return { width: w, height: h, touchesEdge: left === 0 || top === 0 || right === width - 1 || bottom === height - 1,
    dx: shift(left, right, marginX, width), dy: shift(top, bottom, marginY, height) };
}

/** Only for a new foreground copy. Inset both sides by the same amount we
 * translate, so the full-strength pixels keep their scale and the image stays
 * inside the stage. The original archived asset and its crop never change. */
export function centerForeground(item: OwnedCanvasItem, { dx, dy }: ReturnType<typeof foregroundCoverage>): OwnedCanvasItem {
  if (!dx && !dy) return item;
  const mx = Math.abs(dx), my = Math.abs(dy);
  const crop = item.crop ?? { x: 0, y: 0, w: 1, h: 1 };
  return { ...item, x: item.x + (mx + (item.flipX ? -dx : dx)) * item.w,
    y: item.y + (my + (item.flipY ? -dy : dy)) * item.h,
    w: item.w * (1 - 2 * mx), h: item.h * (1 - 2 * my),
    crop: { x: crop.x + mx * crop.w, y: crop.y + my * crop.h,
      w: crop.w * (1 - 2 * mx), h: crop.h * (1 - 2 * my) } };
}

/** Inspect only the crop that will actually be drawn. Reflections preserve the
 * measured spans and border coverage. No second image fetch or raster decode. */
export async function inspectMasterForeground(item: OwnedCanvasItem, bitmap: ImageBitmap, bytes: Uint8Array<ArrayBuffer>) {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  if (Array.from(hash, value => value.toString(16).padStart(2, "0")).join("") !== item.assetSha256)
    throw new Error("前景与归档版本不一致，请关闭后重新选择。");
  const { x, y, w, h } = item.crop ?? { x: 0, y: 0, w: 1, h: 1 };
  const sw = w * bitmap.width, sh = h * bitmap.height;
  const scale = Math.min(1, 512 / Math.max(sw, sh));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(sw * scale));
  canvas.height = Math.max(1, Math.round(sh * scale));
  try {
    const context = canvas.getContext("2d");
    if (!context) throw new Error("无法检查透明前景，请保留完整图片组。");
    context.drawImage(bitmap, x * bitmap.width, y * bitmap.height, sw, sh, 0, 0, canvas.width, canvas.height);
    return foregroundCoverage(context.getImageData(0, 0, canvas.width, canvas.height));
  } finally { canvas.width = canvas.height = 0; }
}
