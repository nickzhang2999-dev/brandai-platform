---
name: targeted-revision
description: 针对选定作品或其中一层准备修改，保留其他内容。
metadata:
  version: "1"
---

核对用户指定的作品、版本和允许变动的范围。需要判断像素内容时读取 observe_canvas 和 inspect_visual；需要确认此前任务交付时读取 read_work_result。用户仅要求文字建议时，给出具体建议后停在文字。

只有用户明确授权准备编辑时才调用 prepare_edit。返回 {"primarySkill":"targeted-revision","recommendation":"修改范围及保留项","editInstruction":"具体指令"}。改图以目标底图为准，其余版本保留。针对透明度或水平翻转，核对当前图层即可，分别返回 layerChange 为 {"kind":"opacity","value":0.6} 或 {"kind":"flip-horizontal","value":true}，并将 editInstruction 设为 null。value 是最终值，设计师确认后才在画布执行。无法确定修改对象时可单独返回 question。

选中的是已拆分的透明图片图层时，换颜色、改纹理等要求也可以准备改稿。用 editInstruction 描述这一层可见内容的改动和保留项。原稿、其他图层和画布位置由产品保留。设计师能对照归档的两版，并决定是否替换。local-edit 和 layer-edit 可用 read_skill_reference 按需查阅。
