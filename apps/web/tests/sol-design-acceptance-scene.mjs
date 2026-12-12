import { createHash } from "node:crypto";
import sharp from "sharp";
import { emptyOwnedDocument } from "../src/lib/owned-canvas-model.ts";

// Original schematic source images. Render from a fixed allowlist, never fetch a URL or load user SVG.
export const hash = data => createHash("sha256").update(data).digest("hex");
const art = {
  cup: '<rect x="93" y="87" width="214" height="385" rx="48" fill="url(#metal)"/><rect x="88" y="48" width="224" height="78" rx="24" fill="#286678"/><path d="M92 117h216M126 150v265" stroke="white" stroke-width="7" opacity=".38"/><path d="M147 47V35q0-22 22-22h62q22 0 22 22v12" stroke="#286678" fill="none" stroke-width="14"/><text x="200" y="360" fill="#13475a">TIDE</text>',
  serum: '<rect x="86" y="181" width="228" height="282" rx="44" fill="url(#glass)"/><rect x="146" y="18" width="108" height="140" rx="50" fill="#6f3923"/><rect x="115" y="113" width="170" height="94" rx="8" fill="#a77c42"/><rect x="89" y="252" width="222" height="137" fill="#fff7e8"/><path d="M116 212v227" stroke="white" stroke-width="12" opacity=".3"/><text x="200" y="315" fill="#68321a">MIRA</text><text x="200" y="357" font-size="20">30 mL</text>',
  can: '<rect x="92" y="42" width="216" height="420" rx="36" fill="#ed4419"/><path d="M111 45h178M111 458h178" stroke="#dbdcda" stroke-width="14"/><circle cx="200" cy="294" r="84" fill="#ffdc63"/><path d="M200 210q-8-56 53-61q-6 51-53 61" fill="#3b7f43"/><path d="M114 82v342" stroke="white" stroke-width="12" opacity=".16"/><text x="200" y="148" fill="white" font-size="63">POP</text>',
  fan: '<rect x="175" y="248" width="50" height="178" fill="#647c77"/><rect x="75" y="420" width="250" height="40" rx="18" fill="#365752"/><circle cx="200" cy="194" r="181" fill="#395953"/><circle cx="200" cy="194" r="153" fill="#d8e3de"/>' +
    Array.from({length: 28}, (_, i) => '<path d="M200 44v150" transform="rotate(' + i*360/28 + ' 200 194)" stroke="#597f76" stroke-width="7"/>').join("") + '<circle cx="200" cy="194" r="52" fill="#29453e"/>',
  camera: '<rect x="36" y="109" width="100" height="54" rx="6" fill="#7189ac"/><rect x="16" y="147" width="368" height="238" rx="35" fill="#60738e"/><rect x="16" y="199" width="368" height="166" rx="22" fill="#1b2534"/><circle cx="237" cy="274" r="116" fill="#111621" stroke="#7c8dad" stroke-width="8"/><circle cx="237" cy="274" r="82" stroke="#33415f" stroke-width="23" fill="#264278"/><circle cx="237" cy="274" r="60" fill="#101826"/><circle cx="212" cy="243" r="15" fill="#7d9ddd"/><text x="73" y="183" font-size="25" fill="white">NØR</text>',
};
for (const [sku, label, amount, bg, fg] of [
  ["beans", "GROVE", "200 g", "#482619", "#f9cc87"], ["oats", "MILL", "350 g", "#b24e22", "#ffe9aa"],
]) {
  art[sku] = '<path d="M50 50H350L331 120L362 446L312 470H88L38 446L69 120Z" fill="' + bg +
    '"/><path d="M59 80H341M60 432H340" stroke="#fff" stroke-width="7" opacity=".3"/><g fill="' + fg +
    '"><text x="200" y="200" font-size="54">' + label + '</text><text x="200" y="382" font-size="24">' + amount +
    '</text><ellipse cx="200" cy="278" rx="28" ry="52" transform="rotate(36 200 278)"/></g>';
}
export async function makeAssets() {
  const assets = new Map();
  for (const [sku, body] of Object.entries(art)) {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 500" width="800" height="1000" font-family="sans-serif" font-weight="bold" font-size="36" text-anchor="middle">' +
      '<defs><linearGradient id="metal"><stop stop-color="#5097a1"/><stop offset=".38" stop-color="#ccf7ef"/><stop offset="1" stop-color="#297584"/></linearGradient>' +
      '<linearGradient id="glass"><stop stop-color="#561b0b"/><stop offset=".38" stop-color="#f5a352"/><stop offset="1" stop-color="#581803"/></linearGradient></defs>' +
      '<ellipse cx="200" cy="467" rx="157" ry="24" fill="black" opacity=".14"/>' + body + '</svg>';
    const bytes = await sharp(Buffer.from(svg)).png().toBuffer();
    assets.set("/fixture/" + sku, { bytes, sha256: hash(bytes) });
  }
  return assets;
}
export function createScene(panels, assets) {
  const doc = emptyOwnedDocument();
  let offset = 0;
  panels.forEach((p, i) => {
    const prefix = "shape:" + "abc"[i], w = p.w ?? 800, h = p.h ?? 800;
    const [bg, ink, accent] = p.colors;
    const layer = (name, kind, x, y, width, height, props) => doc.items.push({
      id: prefix + name, kind, x: x + offset, y, w: width, h: height, opacity: 1, rotation: 0,
      ...(name ? { frameId: prefix } : {}), ...props,
    });
    const label = (id, text, y, fontSize, more = {}) => layer(id, "text", 48, y, w-96, fontSize * 1.65,
      { fill: ink, text, fontSize, strokeWidth: 0, ...more });
    const image = (id, sku, x, y, width) => {
      const url = "/fixture/" + sku;
      layer(id, "image", x, y, width, width*1.25, { url, assetId: sku, assetSha256: assets.get(url).sha256,
        ...(p.locked ? { locked: true } : {}) });
    };
    layer("", "frame", 0, 0, w, h, { fill: bg, strokeWidth: 0 });
    layer("Orb", "shape", w-400, 230, 364, 364, { fill: accent, shape: "ellipse", strokeWidth: 0 });
    layer("Rule", "shape", 48, 100, w-96, 2, { fill: ink, shape: "rect", strokeWidth: 0 });
    label("Label", p.label, 44, 22, { locked: true, letterSpacing: 2, fontWeight: "bold" });
    label("Title", p.title, 240, 50, { h: 124, fontWeight: "bold" });
    label("Deck", p.deck, 374, 23);
    label("Note", p.note, h-85, 19, { locked: true });
    image("Product", p.sku, p.second ? 362 : w-384, p.second ? 280 : 172, p.second ? 202 : 344);
    if (p.second) image("Second", p.second, 528, 183, 200);
    if (p.secret) label("Secret", p.secret, 110, 24, { hidden: true });
    p.sections?.forEach((description, index) => {
      const y = 726 + 385 * index;
      const groupId = "group:part" + index;
      layer("Panel" + index, "shape", 36, y, w-72, 340, { shape: "rect", fill: accent, strokeWidth: 0, opacity: .4, groupId });
      label("Step" + index, "0" + (index + 2), y+35, 24, { x: offset+80, groupId });
      label("Section" + index, "产品特点", y+88, 60, { x: offset+80, groupId, fontWeight: "bold" });
      label("Detail" + index, description, y+218, 28, { x: offset+80, groupId });
    });
    offset += w + 40;
  });
  return doc;
}
