import { expect, it } from "vitest";
import { deliveryRequest } from "../src/lib/sol-delivery-request";

const edit = "这是一期钟表展的横版图录。请把选中怀表旁边的中文主标题「馆藏怀表」改成「掌中光阴」，并把副标题「法国怀表」换成「法国，十九世纪初　·　金与珐琅」。保留中点两侧的全角空格。两处一起给我预演，原来的字体、位置、英文、馆藏编号、图片裁切和装饰都不要动。不用看图。";

it.each([
  edit, edit.replace("给我", ""), edit.replace("横版", ""),
  "这是横版图录。请给我看看主标题和副标题现在在哪里。",
  "方图和横版上各有一处文字，请给我预演修改后的效果。",
  "这是主图，标题「五月的风」。我要看标题的位置。",
  "这几张是已有的多渠道母稿，请核对方图和竖版的文案。",
  "当前横幅的副标题要换成「方图与海报」，请做一下预演。",
  "把方图的标题换成横幅，给我预演。",
  "给我看看方图和横幅的标题是否一样。",
  "这是已经做成横版的图录。给我看看中文标题。",
  "请给我横幅标题的坐标。",
  "给我统计方图和横幅的数量。",
  "给我横版图录里的编号。",
  "请做一个横版标题的预演。",
  "给我讲讲制作方图需要注意的地方。",
  "我需要知道横版的尺寸和位置。",
  "刚才做的方图和横幅在哪里？",
  "能否把这张方图适配成竖版？",
  "如果要做母稿，哪些素材需要准备？",
  "请把「给我做一套方图和横幅」放到这张竖版的标题里。",
])("does not turn canvas context, copy or questions into new frames %#", message => {
  expect(deliveryRequest(message).requested).toBe(false);
});

it.each([
  ["请用这个商品制作方图和横幅。", ["square", "landscape"]],
  ["这是横版图录，请用它做一套方图和竖版。", ["square", "portrait"]],
  ["原稿为 1600×900。给我一张方图。", ["square"]],
  ["给我方图和横版。", ["square", "landscape"]],
  ["给我一张电商方图。", ["square"]],
  ["我要一套电商主图、小红书竖版和首页横幅。", ["square", "portrait", "landscape"]],
  ["请帮我设计一套方图和竖版，横幅只是用来参考。", ["square", "portrait"]],
  ["做一张方图。竖版和横幅已有。", ["square"]],
  ["请把已有的方图适配成横幅。", ["landscape"]],
  ["把横版改成竖图。", ["portrait"]],
  ["请将方图转换为横幅和竖版。", ["landscape", "portrait"]],
  ["请把母稿做成竖版和横幅。", ["portrait", "landscape"]],
  ["方图和横幅各做一张。", ["square", "landscape"]],
  ["请给我做一套多尺寸排版。尺寸为方图、竖版、横幅。", ["square", "portrait", "landscape"]],
  ["做一套渠道图，方图，竖版和横幅。", ["square", "portrait", "landscape"]],
  ["请做一套图。尺寸为方图和横幅。", ["square", "landscape"]],
  ["请做多尺寸排版。\n电商方图 1080×1080\n首页横幅 1920×1080", ["square", "landscape"]],
  ["请做一套竖版和横幅，不要重新生成产品图。", ["portrait", "landscape"]],
  ["标题用春日，做一套主图、竖版海报和横幅。", ["square", "portrait", "landscape"]],
  ["用选中的商品制作母稿，保留原图，不用重新生图。", []],
] as const)("binds the requested outputs to the creation or conversion %#", (message, sizes) => {
  expect(deliveryRequest(message)).toMatchObject({ requested: true, sizes });
});

it("keeps labelled copy literal even when the text contains actions or size names", () => {
  const message = "请从横版做一张方图。主标题「别做竖版」，副标题“母稿，横幅　·　预演”，眉题：不做横图。";
  expect(deliveryRequest(message)).toMatchObject({
    requested: true, sizes: ["square"],
    copy: { title: "别做竖版", subtitle: "母稿，横幅　·　预演", kicker: "不做横图" },
  });
  expect(deliveryRequest("请把横幅转为方图，副标题改成「天涯」。"))
    .toMatchObject({ requested:true, sizes:["square"], copy:{subtitle:"天涯"} });
});

it.each([
  "请勿创建母稿或多尺寸画框。", "不要把方图转换为横幅。", "别新建方图和横幅。",
  "做一套方图、竖版和横幅。先不用做了。", "做一套方图和横幅，只给建议。",
  "做一套竖版和横幅，不要再生成。", "只用给我预演做方图和横幅的效果，不新建画框。",
  "做一套方图和横幅，不要文案。", "请适配方图和横幅，同时移动原稿标题。",
])("keeps refusal, review and existing-object edits out of delivery %#", message => {
  expect(deliveryRequest(message).requested).toBe(false);
});
