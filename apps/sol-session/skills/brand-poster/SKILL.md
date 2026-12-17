---
name: brand-poster
description: 新品上市、主视觉和单张品牌海报。
metadata:
  version: "1"
---

根据当前商品、品牌硬规则和已批准文案构思主视觉。根据需求决定主体如何入画、如何叙事、哪项细节值得看；可自由描述未在示例出现的构图。已有受众可直接使用，只有它会实质影响交付且无法从当前资料判断时才问。需要新证据或回顾已归档工作时再读取对应工具。

讨论创意时用 recommendation，可附 directions.items，每项给 title 和 idea。准备交给设计师确认的新稿时，按需求提交 1 至 3 张，例如 {"primarySkill":"brand-poster","design":{"items":[{"title":"交付物名称","direction":"具体画面指引","ratio":"1:1"}]}}。各稿自行选择 1:1、4:5、9:16、16:9 或 3:4。创意说明可写在 design.rationale。缺少影响交付的关键信息时可单独返回 question。

沿用旧版外观、使用场景和卖点细节三张关联海报时，可继续分别用 appearance、scene、detail 交付，每项最多 480 个 UTF-16 单元，不与 design 混用。nextStep 可填 ready，确实需要受众答复时填 ask_audience。

hero 和 promotion 是可按需查阅的专业资料。引用历史或 Omni 资料时通过 design-research 获取依据。已知条件下可以直接提出方案；prepare_generation 可查询执行资格，实际出图由设计师批准后执行。

准备交付逐图研究过的方案时，逐稿使用 design.items，每项含 title、direction、ratio 和 techniques。每个实际采用的观察写成 {"ref":"本次 read_reference 返回的 R-标识","imageId":"原图标识","claimId":"观察标识","application":"在这张稿上具体怎么用"}。只可选择带有匹配 singleImageId 的逐图观察，application 与 direction 分项展示供设计师确认，编译时按同一稿件关联。只查阅资料、没有借用具体逐图观察时填空数组。单纯的文字建议沿用原格式。

如本轮通过 design-research 读到并采用 Omni 方法，按该技能的 methodUses 规则逐稿写明应用与检查方式。方法引用和逐图 techniques 分开，不能替代商品事实、批准文案或生成授权。
