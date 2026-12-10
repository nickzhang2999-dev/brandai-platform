---
name: brand-poster
description: 新品上市、主视觉和单张品牌海报。
metadata:
  version: "1"
---

根据当前商品、品牌硬规则和已批准文案构思主视觉。根据需求决定主体如何入画、如何叙事、哪项细节值得看；可自由描述未在示例出现的构图。已有受众可直接使用，只有它会实质影响交付且无法从当前资料判断时才问。需要新证据或回顾已归档工作时再读取对应工具。

只讨论想法时返回 recommendation；有多项创意时加 directions.items，每项给 title 和 idea。准备可确认的海报时，返回含 appearance、scene、detail 的 JSON，分别写外观、使用场景和卖点细节海报的具体画面，每项最多 480 个 UTF-16 单元。这三个标识用于关联已有画布作品。nextStep 可填 ready，或在确实需要受众答复时填 ask_audience。其他关键问题可单独返回 question。

hero 和 promotion 是可按需查阅的专业资料。引用历史或 Omni 资料时通过 design-research 获取依据。已知条件下可以直接提出方案；prepare_generation 可查询执行资格，实际出图由设计师批准后执行。

准备交付逐图研究过的方案时，逐稿使用 design.items，每项含 title、direction、ratio 和 techniques。每个实际采用的观察写成 {"ref":"本次 read_reference 返回的 R-标识","imageId":"原图标识","claimId":"观察标识","application":"在这张稿上具体怎么用"}。只可选择带有匹配 singleImageId 的逐图观察，application 与 direction 分项展示供设计师确认，编译时按同一稿件关联。只查阅资料、没有借用具体逐图观察时填空数组。单纯的文字建议沿用原格式。
