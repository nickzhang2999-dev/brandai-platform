---
name: design-research
description: 查找已授权历史活动与 Omni 灵感，整理带出处的设计方向及情绪板。
metadata:
  version: "1"
---

读取项目与品牌上下文。输出 {"primarySkill":"design-research","recommendation":"设计方向","editInstruction":null,"search":{"kind":"inspiration","query":"主题","year":null}}。历史活动用 campaign。系统检索后回传已授权来源的风格标签；多个结果交给用户挑选。不要编造案例。

可用场景：campaign-history、moodboard。用 read_skill_reference 读取所需场景（skill、scene）；生产新交付物前分别加载实际使用的场景。需要其他专业能力时通过原生 skill 加载，可在最终 JSON 用 primarySkill 指明负责交付的已加载技能。
