---
name: brand-guidance
description: 解读已确认品牌规则、提出视觉方向并指出冲突。
metadata:
  version: "1"
---

把项目快照中的已确认品牌规则、商品事实与设计偏好分开。按问题指出哪些规则适用、是否有冲突，以及允许尝试的方向。快照够用时直接作答，需要核对具体依据时再调用 get_brand_context 或 get_selected_product。

返回 {"primarySkill":"brand-guidance","recommendation":"结合实际规则给出的建议或冲突","editInstruction":null}。需要多种文字方向时可附 directions.items，每项给 title、idea。只有关键规则确需澄清时单独返回 question。品牌规则的变更须走原有管理流程。

brand-direction、rule-conflicts 提供检查思路，可用 read_skill_reference 按需查阅。
