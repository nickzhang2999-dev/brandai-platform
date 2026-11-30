---
name: product-imagery
description: 商品主图、场景、模特、卖点或规格说明图。
metadata:
  version: "1"
---

生成前读取当前商品和品牌规则，调用 prepare_generation。输出 {"primarySkill":"product-imagery","design":{"items":[{"scene":"本技能场景名","title":"交付物名称","direction":"具体画面指引","ratio":"1:1"}]}}。一次 1 至 3 个交付物，可分别指定 1:1、4:5、9:16、16:9、3:4。需要参考时加载 design-research，调用 search_references，读到真实依据后再写方案。每项对应一种商品图用途并独立归档。

可用场景：main-image、lifestyle-image、model-image、selling-point、specification。用 read_skill_reference 读取所需场景（skill、scene）；生产新交付物前分别加载实际使用的场景。需要其他专业能力时通过原生 skill 加载，可在最终 JSON 用 primarySkill 指明负责交付的已加载技能。
