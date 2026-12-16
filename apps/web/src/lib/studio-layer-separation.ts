import type { StudioLayerSeparationReport } from "@brandai/contracts";

type Pixels = { data: Uint8Array | Uint8ClampedArray; width: number; height: number };
type Region = StudioLayerSeparationReport["regions"][number];
type Contact = NonNullable<StudioLayerSeparationReport["contactRegions"]>[number];

// Match the compositing check's nearest pixel centres. Each cell retains only
// the front two contributing samples, packed as (order + 1, R, G, B).
// A translucent contributor blocks opaque contour attribution. Preserve
// its order for the separate check of the visible lower edge of glass etc.
const TRANSLUCENT = 128;
const orderOf = (sample: number) => sample >>> 24;
const lightness = (rgb: number) => (54 * (rgb >>> 16 & 255) + 183 * (rgb >>> 8 & 255) + 19 * (rgb & 255)) / 256;
function distance(a: number, b: number) {
  return Math.max(Math.abs((a & 255) - (b & 255)), Math.abs(((a >>> 8) & 255) - ((b >>> 8) & 255)),
    Math.abs(((a >>> 16) & 255) - ((b >>> 16) & 255)));
}

type Tile = { minX: number; minY: number; maxX: number; maxY: number; horizontal: number; vertical: number; count: number };

/** Pixel triage only. Look for high-contrast contours that would remain in
 * the same place when the foremost layer is hidden. This cannot verify a
 * complete silhouette, distinguish every shadow, or see through multiple
 * occluders. Absence of a match is deliberately inconclusive. */
export class StudioLayerSeparation {
  private front: Uint32Array | null;
  private behind: Uint32Array | null;
  private next: number;
  private readonly width: number;
  private readonly height: number;

  constructor(private readonly sourceWidth: number, private readonly sourceHeight: number,
    private readonly layerCount: number, private readonly topDown = false) {
    if (![sourceWidth, sourceHeight, layerCount].every(Number.isInteger) || layerCount < 2 || layerCount > 10
      || Math.min(sourceWidth, sourceHeight) < 1 || Math.max(sourceWidth, sourceHeight) > 16384)
      throw new RangeError("Invalid layer separation dimensions");
    const scale = Math.min(1, 1024 / Math.max(sourceWidth, sourceHeight));
    this.width = Math.max(1, Math.floor(sourceWidth * scale));
    this.height = Math.max(1, Math.floor(sourceHeight * scale));
    this.front = new Uint32Array(this.width * this.height);
    this.behind = new Uint32Array(this.width * this.height);
    this.next = topDown ? layerCount - 1 : 0;
  }

  unavailable() { this.front = null; this.behind = null; }

  addDecoded({ data, width, height }: Pixels, order: number) {
    if (!this.front || !this.behind) return;
    if (order !== this.next || order < 0 || order >= this.layerCount
      || width !== this.sourceWidth || height !== this.sourceHeight || data.length !== width * height * 4) {
      this.unavailable();
      return;
    }
    this.next += this.topDown ? -1 : 1;
    for (let y = 0; y < this.height; y++) {
      const row = Math.floor((y + .5) * height / this.height) * width;
      for (let x = 0; x < this.width; x++) {
        const i = y * this.width + x, src = (row + Math.floor((x + .5) * width / this.width)) * 4;
        const alpha = data[src + 3]!;
        // Ignore faint compression noise only in this diagnostic, never in the archive.
        if (alpha <= 12) continue;
        const tag = alpha >= 220 ? order + 1 : TRANSLUCENT + (alpha >= 96 ? order + 1 : 0);
        const sample = (tag << 24)
          | (data[src]! << 16) | (data[src + 1]! << 8) | data[src + 2]!;
        if (this.topDown) {
          if (!this.front[i]) this.front[i] = sample;
          else if (!this.behind[i]) this.behind[i] = sample;
        } else {
          this.behind[i] = this.front[i]!;
          this.front[i] = sample;
        }
      }
    }
  }

  finish(): StudioLayerSeparationReport {
    const base = { revision: "layer-separation-r1" as const, layerCount: this.layerCount };
    const { front, behind } = this;
    this.unavailable();
    if (!front || !behind || this.next !== (this.topDown ? -1 : this.layerCount))
      return { ...base, status: "UNAVAILABLE", regions: [] };
    const regions = this.findEdges(front, behind);
    return { ...base, status: regions.length ? "SUSPECTED_RESIDUE" : "INCONCLUSIVE", regions,
      contactRegions: this.findContacts(front, behind) };
  }

  // A dark band following the base of an object may be its shadow, an
  // incomplete cut or just texture. Offer a local review without changing
  // the repeated-contour verdict. Require the same opaque lower layer
  // across a two-sided trough and a continuous run of neighbouring columns.
  private findContacts(front: Uint32Array, behind: Uint32Array) {
    const { width, height } = this;
    const radius = Math.max(2, Math.round(Math.max(width, height) / 100));
    type Run = { start: number; end: number; min: number; max: number; last: number; count: number };
    const runs = new Map<number, Run>(), regions: Contact[] = [];
    const upperAt = (i: number) => orderOf(front[i]!) & 127;
    function trough(x: number, y: number, upper: number, lower: number) {
      const at = (row: number) => {
        const i = row * width + x;
        const pixel = upper && (upperAt(i) === upper || orderOf(front[i]!) === TRANSLUCENT) ? behind[i]! : front[i]!;
        return orderOf(pixel) === lower ? lightness(pixel) : NaN;
      };
      const reference = Math.min(at(y - 2 * radius), at(y + 3 * radius));
      let previous = Infinity, low = Infinity;
      for (let row = y - radius; row <= y + 2 * radius; row++) {
        const luma = at(row);
        low = Math.min(low, Math.max(previous, luma));
        previous = luma;
      }
      return reference - low >= 40;
    }
    const finishRun = (pair: number, run: Run) => {
      if (run.count < Math.max(8, radius * 3) || run.count < (run.end - run.start + 1) * .75) return;
      const lower = pair & 15;
      // Avoid highlighting a seam or stripe running right across the scene.
      const before = run.start - 3 * radius, after = run.end + 3 * radius;
      if ((before < 0 || trough(before, run.min, 0, lower)) && (after >= width || trough(after, run.last, 0, lower))) return;
      const left = Math.floor(Math.max(0, run.start - 2 * radius) * this.sourceWidth / width);
      const top = Math.floor((run.min - 2 * radius) * this.sourceHeight / height);
      regions.push({ upperOrder: (pair >>> 4) - 1, lowerOrder: lower - 1, left, top,
        width: Math.ceil(Math.min(width, run.end + 2 * radius + 1) * this.sourceWidth / width) - left,
        height: Math.ceil((run.max + 3 * radius + 1) * this.sourceHeight / height) - top,
        alignedColumns: run.count });
    };
    for (let x = 0; x < width; x++) {
      let seen = 0;
      for (let y = height - 1; y >= 2 * radius; y--) {
        const i = y * width + x, upper = upperAt(i);
        if (upper < 2 || seen & (1 << upper)) continue;
        seen |= 1 << upper;
        const lower = orderOf(behind[i]!);
        if (!lower || lower >= TRANSLUCENT || y + 3 * radius >= height
          || upperAt(i - 2 * radius * width) !== upper || orderOf(front[i + 3 * radius * width]!) !== lower
          || !trough(x, y, upper, lower)) continue;
        const pair = upper * 16 + lower, run = runs.get(pair);
        if (!run || x - run.end > radius || Math.abs(run.last - y) > radius) {
          if (run) finishRun(pair, run);
          runs.set(pair, { start: x, end: x, min: y, max: y, last: y, count: 1 });
        } else {
          run.end = x; run.last = y; run.min = Math.min(run.min, y); run.max = Math.max(run.max, y); run.count++;
        }
      }
    }
    for (const [pair, run] of runs) finishRun(pair, run);
    return regions.sort((a, b) => b.alignedColumns - a.alignedColumns).slice(0, 4);
  }

  private findEdges(front: Uint32Array, behind: Uint32Array) {
    const { width, height } = this;
    const radius = Math.max(2, Math.round(Math.max(width, height) / 100));
    const span = 4 * radius;
    const offsets = [radius, -radius, radius * width, -radius * width];
    const pairs = new Map<number, Map<number, Tile>>();
    // At most 32 tiles per side. Leave a margin in the row stride to avoid
    // wrapping unrelated left/right edges into one connected component.
    const stride = Math.ceil(width / span) + 2;
    for (let y = radius; y < height - radius; y++) for (let x = radius; x < width - radius; x++) {
      const p = y * width + x, upper = orderOf(front[p]!), lower = orderOf(behind[p]!);
      if (!lower || upper >= TRANSLUCENT || lower >= TRANSLUCENT || distance(front[p]!, behind[p]!) > 16) continue;
      let horizontal = false, vertical = false;
      for (let d = 0; d < offsets.length; d++) {
        const outside = p + offsets[d]!, inside = p - offsets[d]!;
        // The same two layers must match on the inside, and the same lower
        // layer must be visible on the outside. Uniform hues are insufficient:
        // the contrast across the silhouette must dominate nearby texture.
        if (orderOf(front[outside]!) !== lower || orderOf(front[inside]!) !== upper
          || orderOf(behind[inside]!) !== lower || distance(front[inside]!, behind[inside]!) > 16) continue;
        const contrast = distance(behind[p]!, front[outside]!);
        if (contrast < 60 || contrast < 2 * distance(behind[p]!, behind[inside]!)) continue;
        if (d < 2) horizontal = true;
        else vertical = true;
      }
      if (!horizontal && !vertical) continue;
      const pair = upper * 16 + lower;
      let tiles = pairs.get(pair);
      if (!tiles) pairs.set(pair, tiles = new Map());
      const cell = Math.floor(y / span) * stride + Math.floor(x / span);
      let tile = tiles.get(cell);
      if (!tile) tiles.set(cell, tile = { minX: x, minY: y, maxX: x, maxY: y, horizontal: 0, vertical: 0, count: 0 });
      tile.count++;
      if (horizontal) tile.horizontal++;
      if (vertical) tile.vertical++;
      tile.minX = Math.min(tile.minX, x); tile.maxX = Math.max(tile.maxX, x);
      tile.minY = Math.min(tile.minY, y); tile.maxY = Math.max(tile.maxY, y);
    }

    const regions: Region[] = [];
    for (const [pair, tiles] of pairs) {
      for (const [first, cluster] of tiles) {
        const queue = [first];
        tiles.delete(first);
        for (const cell of queue) {
          for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
            const key = cell + dy * stride + dx, tile = tiles.get(key);
            if (!tile) continue;
            tiles.delete(key); queue.push(key);
            cluster.count += tile.count;
            cluster.horizontal += tile.horizontal; cluster.vertical += tile.vertical;
            cluster.minX = Math.min(cluster.minX, tile.minX); cluster.maxX = Math.max(cluster.maxX, tile.maxX);
            cluster.minY = Math.min(cluster.minY, tile.minY); cluster.maxY = Math.max(cluster.maxY, tile.maxY);
          }
        }
        // A few isolated matches or one straight joint (e.g. tabletop/wall)
        // alone provide weak evidence. Require a contour in both axes.
        if (cluster.count < Math.max(8, 3 * radius) || Math.min(cluster.horizontal, cluster.vertical) < 3) continue;
        const left = Math.floor((cluster.minX - radius) * this.sourceWidth / width);
        const top = Math.floor((cluster.minY - radius) * this.sourceHeight / height);
        regions.push({ upperOrder: (pair >>> 4) - 1, lowerOrder: (pair & 15) - 1,
          left, top, width: Math.ceil((cluster.maxX + radius + 1) * this.sourceWidth / width) - left,
          height: Math.ceil((cluster.maxY + radius + 1) * this.sourceHeight / height) - top, matchedPixels: cluster.count });
      }
    }
    return regions.sort((a, b) => b.matchedPixels - a.matchedPixels).slice(0, 8);
  }
}
