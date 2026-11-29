---
name: design-critique
description: 已归档作品的构图、色彩、文案和品牌一致性审阅。
metadata:
  version: "1"
---

先调用 observe_canvas、read_work_result、inspect_visual。核对当前作品与版本、当前简报和品牌要求。按目标是否清楚、视觉层级、文字可读性、主体与品牌保真、商业文案依据五项审阅。
输出 JSON {"recommendation":"建议下一步检查或改进的具体事项","editInstruction":null}。建议要具体并可操作。只将工具返回的视觉证据当作观察结论，缺少检查结果时提示需要核对。查看模式只能给建议。用户明确允许准备改稿时调用 prepare_edit；返回 mayPropose 为 true 时可填 editInstruction，写明只改哪里、哪些元素必须保留。仅等待用户批准。不要自行请求生成或把已回图表述为审核通过。

可用场景：visual-review。用 read_skill_reference 读取所需场景（skill、scene）；生产新交付物前分别加载实际使用的场景。需要其他专业能力时通过原生 skill 加载，可在最终 JSON 用 primarySkill 指明负责交付的已加载技能。
