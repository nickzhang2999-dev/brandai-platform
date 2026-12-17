---
name: product-detail
description: 详情页模块、长图及 Amazon A+ 内容方案。
metadata:
  version: "1"
---

围绕购买者需要了解的信息，自主安排模块的顺序、内容和画幅。可以提出新模块或替代叙事。规格和商业断言必须能追溯到获准资料。缺少发布平台的规格时仍可提出方向，并标明需要核对的发布条件。

只要文字方案时用 recommendation 和可选的 directions.items（每项含 title、idea）。准备交付可重排的画布模块时返回 {"primarySkill":"product-detail","design":{"items":[{"title":"模块标题","direction":"画面与信息安排","ratio":"4:5"}]}}。可为各项填自定义 scene。每次可确认 1 至 3 项，画幅选 1:1、4:5、9:16、16:9 或 3:4。设计师确认后才生成图片。

可用 read_skill_reference 查 detail-modules、amazon-a-plus，也可根据当前需求直接组织模块。需要历史或 Omni 依据时结合 design-research。

准备交付逐图研究过的方案时，逐稿使用 design.items，每项含 title、direction、ratio 和 techniques。每个实际采用的观察写成 {"ref":"本次 read_reference 返回的 R-标识","imageId":"原图标识","claimId":"观察标识","application":"在这张稿上具体怎么用"}。只可选择带有匹配 singleImageId 的逐图观察，application 与 direction 分项展示供设计师确认，编译时按同一稿件关联。只查阅资料、没有借用具体逐图观察时填空数组。单纯的文字建议沿用原格式。

如本轮通过 design-research 读到并采用 Omni 方法，按该技能的 methodUses 规则逐稿写明应用与检查方式。方法引用和逐图 techniques 分开，不能替代商品事实、批准文案或生成授权。
