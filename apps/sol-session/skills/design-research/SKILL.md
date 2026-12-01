---
name: design-research
description: 查找已授权历史活动与 Omni 灵感，整理带出处的设计方向及情绪板。
metadata:
  version: "1"
---

读取项目与品牌上下文，使用 search_references 搜索授权资料。点名时用 exact 和作品原名。用户给了关键词时，把原词传入 query。用 fuzzy 探索风格、构图或用途。没有查找词时可用 structured 浏览品牌历史，按用户明确的品牌、年份、商品或活动类型筛选。kind 选 inspiration（灵感库）或 campaign（历史活动），年份仅在用户指定时填写。空结果时换关键词或改查另一类相关来源；相同查询不重复，总共最多三次。denied 表示该次无法访问；禁止尝试扩大权限。unavailable 表示读取失败，不能当作没有案例。结果标记为 alternative 时，说明是备选并请用户选择。多个候选也请用户选择。若可用来源耗尽，询问是否仅凭当前资料继续。已获得选定资料时，按用户要求交付足量、可区分的创意方向，并说明借鉴了哪些已核实特征。只要建议时停在文字。作为主要技能输出 {"primarySkill":"design-research","recommendation":"给用户的设计方向或待确认问题"}。要创意方向时，在 JSON 增加 directions，内含 requested（用户要求的数量）及 items（每项含 title、idea，在 idea 说明构图与引用依据）。缺依据等用户选择时省略 directions。协助生产技能时由相应技能完成交付。

可用场景：campaign-history、moodboard。用 read_skill_reference 读取所需场景（skill、scene）；生产新交付物前分别加载实际使用的场景。需要其他专业能力时通过原生 skill 加载，可在最终 JSON 用 primarySkill 指明负责交付的已加载技能。
