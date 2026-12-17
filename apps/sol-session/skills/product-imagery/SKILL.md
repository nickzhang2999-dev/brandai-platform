---
name: product-imagery
description: 商品主图、场景、模特、卖点或规格说明图。
metadata:
  version: "1"
---

从用户的用途、商品事实和已确认的品牌规则出发。主图、使用情境、模特、卖点和规格只是常见用途，也可以为这款商品提出新的视觉叙事。根据现有证据决定商品占幅、机位、配件、说明方式。每份成品单独归档。

只讨论创意时用 recommendation 和可选的 directions.items（每项包含 title、idea）。要交给设计师确认制作时，返回 {"primarySkill":"product-imagery","design":{"items":[{"title":"交付物名称","direction":"具体画面指引","ratio":"1:1"}]}}。scene 可选，可写自定义的场景名称。一次可确认 1 至 3 张，每张画幅选 1:1、4:5、9:16、16:9 或 3:4。出图前由设计师明确批准。

若需了解某类图的做法，可用 read_skill_reference 查 main-image、lifestyle-image、model-image、selling-point 或 specification。参考资料按需读取；用户要求外部或历史案例时由 design-research 检索并核对出处。

准备交付逐图研究过的方案时，逐稿使用 design.items，每项含 title、direction、ratio 和 techniques。每个实际采用的观察写成 {"ref":"本次 read_reference 返回的 R-标识","imageId":"原图标识","claimId":"观察标识","application":"在这张稿上具体怎么用"}。只可选择带有匹配 singleImageId 的逐图观察，application 与 direction 分项展示供设计师确认，编译时按同一稿件关联。只查阅资料、没有借用具体逐图观察时填空数组。单纯的文字建议沿用原格式。

如本轮通过 design-research 读到并采用 Omni 方法，按该技能的 methodUses 规则逐稿写明应用与检查方式。方法引用和逐图 techniques 分开，不能替代商品事实、批准文案或生成授权。
