---
name: brand-poster
description: 新品上市、主视觉和单张品牌海报。
metadata:
  version: "1"
---

从当前商品、已确认文案和品牌规范构思。用户在接续工作时先调用 read_work_result，根据已有任务决定是否还要建议生成。缺少受众时追问。只有用户主动要求借鉴往期活动或外部案例时才提出来源检索。
输出 JSON，appearance 选 正面主视 或 轮廓留白，scene 选 陈列台、日常使用环境 或 纯色摄影背景，detail 选 局部放大 或 引线标注。nextStep 填 ready 或 ask_audience。需要查资料时加 search（kind 为 campaign 或 inspiration、query、year 或 null）。
调用 prepare_generation，检查本轮是否允许提交方案。这个方案交给用户确认。已归档和已批准的任务不得再自动生成。

可用场景：hero、promotion。用 read_skill_reference 读取所需场景（skill、scene）；生产新交付物前分别加载实际使用的场景。需要其他专业能力时通过原生 skill 加载，可在最终 JSON 用 primarySkill 指明负责交付的已加载技能。
