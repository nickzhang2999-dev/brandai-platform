import { studioConversationNonActionable } from "./studio-conversation-intent";

/** A routing hint only. A change inside a photo needs the image editor,
 * while canvas styling, advice and quoted copy stay in the Agent. */
export function isImageEditRequest(text: string): boolean {
  const instruction = text.replace(/“[^”]*”|"[^"]*"|「[^」]*」|『[^』]*』|‘[^’]*’/g, "").trim();
  if (studioConversationNonActionable({ text: instruction }) ||
      /如何|怎么|请问|你觉得|合不合适|合适不|行不行|建议|点评|评价|分析|讨论|先看|只看|审稿|(?:生成|新建|制作|设计)(?:一张|一幅|新的)|\b(?:how|should|suggest|review|advice)\b/i.test(instruction)) return false;
  return instruction.split(/[，,。；;\n！!]/).some(part => {
    const clause = part.replace(/\s+/g, "");
    if (/别|不(?:要|想|用|必|许|需|能|准|换|改|修改|更换)|无需|禁止|保持不变|维持原样|\b(?:don'?t|do not|never)\b/i.test(part)) return false;
    if (/标题|文字|文案|字体|矩形|方形|圆形|圆角|三角形|形状|色块|画布|画框|背景框|图层|底板|排版|边框|填充|描边|\b(?:title|text|shape|frame|canvas|layer)\b/i.test(part)) return false;
    if (/对齐|移动|挪动|缩放|放大|缩小|位置|角度|旋转|透明度|居中|间距|边距|尺寸|大小|宽度|高度|翻转|裁剪|裁切/.test(clause)) return false;
    return /(?:换|替换|更换|修改|去掉|去除|移除|重绘|抠掉)(?:一下|一个|个|掉|新)?(?:图片|照片|图中|图里|这张图)?(?:的)?(?:背景|场景|天空)|(?:背景|场景|天空)(?:换|改|变成|替换|更换|修改|去掉|去除|移除|重绘)|抠图|修图|局部重绘|调色/.test(clause)
      || /(?:图片|照片|图里|图中|主体|商品|产品|车身|车漆|瓶身|外壳|衣服|鞋子).{0,12}(?:换|改|变|调).{0,8}(?:色|颜色|明暗|光影|光线|亮度)|(?:颜色|色调|车漆|光影|光线|亮度)(?:不好看|不合适|太暗|太亮)?(?:换|改|调|更换|调整)|(?:换|更换|改)(?:一个|个|种|一种)?颜色/.test(clause)
      || /\b(?:change|replace|remove|repaint|swap|edit)\b.{0,45}\b(?:background|sky|colou?r|lighting)\b/i.test(part);
  });
}
