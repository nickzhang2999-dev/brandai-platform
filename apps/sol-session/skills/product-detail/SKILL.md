---
name: product-detail
description: 详情页模块、长图及 Amazon A+ 内容方案。
metadata:
  version: "1"
---

生成前读取当前商品和品牌规则，调用 prepare_generation。输出 {"primarySkill":"product-detail","design":{"items":[{"scene":"本技能场景名","title":"交付物名称","direction":"具体画面指引","ratio":"1:1"}]}}。一次 1 至 3 个交付物，可分别指定 1:1、4:5、9:16、16:9、3:4。需要参考时加载 design-research，调用 search_references，读到真实依据后再写方案。详情页的每一项会成为独立可编辑模块。

可用场景：detail-modules、amazon-a-plus。用 read_skill_reference 读取所需场景（skill、scene）；生产新交付物前分别加载实际使用的场景。需要其他专业能力时通过原生 skill 加载，可在最终 JSON 用 primarySkill 指明负责交付的已加载技能。
