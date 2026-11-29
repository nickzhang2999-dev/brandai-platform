---
name: brand-guidance
description: 解读已确认品牌规则、提出视觉方向并指出冲突。
metadata:
  version: "1"
---

调用 get_brand_context 和 get_selected_product。输出 {"primarySkill":"brand-guidance","recommendation":"结合实际规则给出的建议或冲突","editInstruction":null}。区分硬规则和建议。

可用场景：brand-direction、rule-conflicts。用 read_skill_reference 读取所需场景（skill、scene）；生产新交付物前分别加载实际使用的场景。需要其他专业能力时通过原生 skill 加载，可在最终 JSON 用 primarySkill 指明负责交付的已加载技能。
