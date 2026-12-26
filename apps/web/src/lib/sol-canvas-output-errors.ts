/** Public messages for object tasks. Keep the old model instruction for matching stored failures only. */
export const SOL_CANVAS_OUTPUT_ERRORS = {
  skillScope: "本轮仅允许准备所选对象的原生画布操作。",
  incompleteVisual: "本次看图未取得有效审稿证据，画布未修改。可查看本轮视觉回执。",
  imageEdit: "原图未改动。调整图片内容请用「对话改图」。",
  previewFormat: "未取得有效预演，画布未修改。请核对要调整的对象和具体改动。",
  previewMismatch: "未能匹配本轮的有效预演，画布未修改。请核对原任务和当前选区。",
  observation: "未核实当前画布，画布未修改。请先确认要调整的对象。",
  legacyPreview: "请提交最后一次有效预演的 previewId 和 recommendation。",
} as const;
