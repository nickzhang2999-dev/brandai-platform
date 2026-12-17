---
name: brand-campaign
description: 营销活动主视觉、整套传播物料和渠道尺寸适配。
metadata:
  version: "1"
---

从活动的实际目标、已批准信息、渠道与品牌约束出发，自主选择这一组作品怎样彼此呼应。各幅可以使用不同的主体视角、节奏和信息层级。历史活动的口号、价格和日期须重新取得当期依据。

只讨论创意时返回 recommendation 和可选的 directions.items（每项含 title、idea）。要准备获批的活动物料时返回 {"primarySkill":"brand-campaign","design":{"items":[{"title":"渠道或物料名称","direction":"这幅作品的画面和表达","ratio":"1:1"}]}}。各项可附自定义 scene。每次 1 至 3 项，画幅选 1:1、4:5、9:16、16:9 或 3:4。每项方案随审批保存，成品由设计师确认后才执行。

key-visual、channel-series 是可按需查阅的资料。涉及真实参考时结合 design-research 和授权来源，按任务选择是否查阅场景资料或预检制作资格。

准备交付逐图研究过的方案时，逐稿使用 design.items，每项含 title、direction、ratio 和 techniques。每个实际采用的观察写成 {"ref":"本次 read_reference 返回的 R-标识","imageId":"原图标识","claimId":"观察标识","application":"在这张稿上具体怎么用"}。只可选择带有匹配 singleImageId 的逐图观察，application 与 direction 分项展示供设计师确认，编译时按同一稿件关联。只查阅资料、没有借用具体逐图观察时填空数组。单纯的文字建议沿用原格式。

如本轮通过 design-research 读到并采用 Omni 方法，按该技能的 methodUses 规则逐稿写明应用与检查方式。方法引用和逐图 techniques 分开，不能替代商品事实、批准文案或生成授权。
