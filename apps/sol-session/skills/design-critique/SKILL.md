---
name: design-critique
description: 已归档作品的构图、色彩、文案和品牌一致性审阅。
metadata:
  version: "1"
---

围绕用户实际想解决的问题审稿。描述作品画面时读取选区和 inspect_visual，将观察绑定到实际版本；回顾已归档工作时用 read_work_result。根据需要关注构图、读字、色彩、商品保真、品牌规则或文案依据。现有记录不足以判断的内容应标明待核对。

只查看时交付观察与建议。在画布对象预演中，建议只返回 recommendation，修改须先用 targeted-revision 核对实际预演。图内场景或物体改色请提示选择原图并转到「对话改图」。

在作品审阅流程中，按要求返回 {"primarySkill":"design-critique","recommendation":"依据所见给出的具体建议","editInstruction":null}。用户明确授权准备改稿且本轮提供 prepare_edit 时，用它核对对象和权限，再写修改范围及保留项，等待确认。图片已回传和专业审稿通过是两项单独的结论。

可按需读取 visual-review 专业资料。
