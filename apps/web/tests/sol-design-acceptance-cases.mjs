// Nine public simulation briefs. A held-out JSON file carries the tenth.
// Geometric fixtures exercise the real canvas locally. They are NOT photographic product assets.
export const blindHash = "71d1e13b94211596ad9dc3215cd0df5d34ed4e6d9078077dea708b75f80478ac";
const copy = (id, value) => ({ id, action: "text", value });
const style = (id, size, color) => ({ id, action: "typography", size, color });
const place = (id, left, top, width) => ({ id, action: "frame-layout", left, top, width });
const move = (id, dx, dy) => ({ id, action: "move", dx, dy });
const fade = (id, value) => ({ id, action: "opacity", value });
const summer = {
  sku: "cup", label: "TIDE     /     SUMMER     01", title: "水杯", deck: "冰川蓝   /   500 mL",
  note: "夏日随行杯系列", colors: ["#e0f5f0", "#06475a", "#91dbce"],
};
const grove = {
  sku: "beans", label: "GROVE     /     ROAST", title: "新品", deck: "深烘焙   ·   200 g",
  note: "GROVE  /  城市烘焙系列", colors: ["#fff0d5", "#3b2d25", "#f8b383"],
};
export const orders = [
  {
    id: "s01", title: "保温杯夏季推广",
    brief: "同一只冰川蓝杯做 800 方图和 1280×720 横幅。两张都写「带走一口凉」，横幅把杯子靠右放大，保持杯盖、瓶身标记、容量，不许加保冷时长。",
    review: ["两张独立成品，杯子比例一致，横版占宽 35% 且右侧留白 5%", "杯盖和 TIDE 字标完整，规格为 500 mL，没有时长承诺"],
    panels: [summer, { ...summer, w: 1280, h: 720 }],
    bad: place("bProduct", .8, .15, .35), failure: "outside_frame",
    ops: [copy("aTitle", "带走一口凉"), copy("bTitle", "带走一口凉"), place("bProduct", .6, .1, .35), style("bTitle", 80)],
    expected: { aTitle: { text: "带走一口凉" }, bTitle: { text: "带走一口凉", fontSize: 80 },
      bProduct: { x: 1608, y: 72, w: 448, h: 560 } },
  },
  {
    id: "s02", title: "护肤品新品上市",
    brief: "琥珀玻璃精华瓶配米白底。标题写「晚间仪式」，改成深褐 60 号。压低后面的圆形色块，让高光与玻璃棱线可见。只写产品规格，别补功效。",
    review: ["玻璃边缘清晰，标签为 MIRA / 30 mL，不增减滴管", "标题颜色 #50352c，背景圆透明度 42%，规格与标题分层"],
    panels: [{ sku: "serum", label: "MIRA     /     NEW FORMULA", title: "新品", deck: "精华液   ·   30 mL",
      note: "晚间系列    /    精华液", colors: ["#fbf6ee", "#785442", "#eab596"] }],
    bad: copy("aProduct", "药妆"), failure: "unsupported_action",
    ops: [copy("aTitle", "晚间仪式"), style("aTitle", 60, "#50352c"), fade("aOrb", .42)],
    expected: { aTitle: { text: "晚间仪式", fontSize: 60, fill: "#50352c" }, aOrb: { opacity: .42 } },
  },
  {
    id: "s03", title: "气泡饮促销",
    brief: "把门店橘子气泡饮的旧促销改为「两罐 18 元」。6 月 18 日，仅限到店，不叠加其他优惠。用醒目的大字，日期放副标题，罐子不要挡住价格。",
    review: ["两罐总价而非单罐价，日期和限制两项齐全", "价格完整，没有原价划线、满减或第二档促销"],
    panels: [{ sku: "can", label: "POP     /     CITRUS", title: "第二件半价", deck: "活动预告",
      note: "仅限到店    /    不叠加其他优惠", colors: ["#ffcf30", "#5c2117", "#ff7421"] }],
    bad: copy("aNote", "全场通用"), failure: "object_protected",
    ops: [copy("aTitle", "两罐 18 元"), style("aTitle", 68), copy("aDeck", "6 月 18 日   ·   橘子气泡饮")],
    expected: { aTitle: { text: "两罐 18 元", fontSize: 68 }, aDeck: { text: "6 月 18 日   ·   橘子气泡饮" } },
  },
  {
    id: "s04", title: "小家电详情长图",
    brief: "800×1600 桌扇详情页三段，第一段保留商品，第二段标题改为「三挡风速」，第三段标注「USB-C 供电」。两处标题原来都叫「产品特点」，底部提示不要裁掉。",
    review: ["整张长图三段顺序正确，首屏独立标题未改", "第二段和第三段标题准确配对，末端用电提示完整，无续航承诺"],
    panels: [{ sku: "fan", label: "AIR     /     03", title: "桌边有风", deck: "桌面循环扇", h: 1600,
      note: "使用提示    /    不含电池，需外接电源", colors: ["#f0f3e9", "#23484a", "#a7c9b2"],
      sections: ["按键切换   /   低 · 中 · 高", "随附线材   /   1 m"] }],
    bad: { action: "resize", id: "a", width: 800, height: 1280 }, failure: "object_protected",
    ops: [copy("aSection0", "三挡风速"), copy("aSection1", "USB-C 供电")],
    expected: { aSection0: { text: "三挡风速" }, aSection1: { text: "USB-C 供电" } },
  },
  {
    id: "s05", title: "食品包装推广",
    brief: "纠正燕麦袋外的净含量为「原味燕麦片 · 350 g」。包装袋和品牌标识锁定，拿掉装饰圆，保留原料说明。",
    review: ["燕麦包装正面 MILL 与 350 g 无损，外部规格一致", "装饰圆完全不可见，无新增营养或健康卖点"],
    panels: [{ sku: "oats", label: "MILL     /     ORIGINAL", title: "谷物早餐", deck: "原味燕麦片 · 300 g",
      note: "原料    /    燕麦", colors: ["#fff6db", "#713829", "#eeb673"], locked: true }],
    bad: move("aProduct", -30, 0), failure: "object_protected",
    ops: [copy("aDeck", "原味燕麦片 · 350 g"), fade("aOrb", 0)],
    expected: { aDeck: { text: "原味燕麦片 · 350 g" }, aOrb: { opacity: 0 } },
  },
  {
    id: "s06", title: "数码相机主视觉",
    brief: "用冷色夜景凸显相机，镜头不能变形或遮住。机器右移 16 像素再上移 24，背光降到六成，标题改「夜色入镜」，不要凭空添镜头或参数。",
    review: ["镜头结构与原稿一致，机身不变形且和文字无重叠", "背光可分辨，透明度 60%，产品相对原位偏移 (+16,-24)"],
    panels: [{ sku: "camera", label: "NØR     /     FRAME 06", title: "相机", deck: "石墨灰   ·   随身相机",
      note: "NØR    /    夜行系列", colors: ["#0e1827", "#eef6ff", "#507dd1"] }],
    bad: style("aOrb", 22), failure: "unsupported_action",
    ops: [move("aProduct", 16, -24), fade("aOrb", .6), copy("aTitle", "夜色入镜")],
    expected: { aProduct: { x: 432, y: 148 }, aOrb: { opacity: .6 }, aTitle: { text: "夜色入镜" } },
  },
  {
    id: "s07", title: "同一品牌系列海报",
    brief: "沿用 GROVE 确认的版式，日场「晨间一杯」、夜场「深夜一杯」，两张都用 56 号字、同一标志位置，夜场保留深底。不要套用其他品牌的文案。",
    review: ["日夜两款标题不同且具有系列感，版式依据为 GROVE 模拟规则 v2", "商标坐标一致，两稿均不出现他牌。实际记忆调取需查服务端记录"],
    panels: [grove, { ...grove, colors: ["#34342a", "#fbe9c7", "#635644"] }],
    bad: move("bLabel", 50, 0), failure: "object_protected",
    ops: [copy("aTitle", "晨间一杯"), copy("bTitle", "深夜一杯"), style("aTitle", 56), style("bTitle", 56)],
    expected: { aTitle: { text: "晨间一杯", fontSize: 56 }, bTitle: { text: "深夜一杯", fontSize: 56 } },
  },
  {
    id: "s08", title: "多商品组合活动",
    brief: "同页有咖啡豆单品、杯子单品和组合装，标题都叫「新品」。只改组合装标题为「通勤组合」，让杯子靠右，咖啡豆保持原位。不露出隐藏的旧价。",
    review: ["三幅画面各自商品正确，两幅单品画面像素不变", "组合装有两件不同商品，杯在右，旧价不可见。资料隔离另查数据库权限"],
    panels: [grove, { ...summer, title: "新品" }, { ...grove, label: "GROVE     ×     TIDE", deck: "咖啡豆 200 g  +  杯 500 mL",
      note: "城市通勤系列    /    组合装", second: "cup", secret: "旧价 59 元" }],
    bad: copy("cSecret", "限量"), failure: "object_protected",
    ops: [copy("cTitle", "通勤组合"), move("cSecond", 48, 0)],
    expected: { cTitle: { text: "通勤组合" }, cSecond: { x: 2256 } },
  },
  {
    id: "s09", title: "已有作品反复改稿",
    brief: "先把杯图改成「轻装出发」。我会手工把副标题改为「内部试色 · 不对外销售」。再把主标题改为「从容出门」，撤销后重做，确保我的备注一直在。",
    review: ["重做后只有新主标题和手写备注，旧字不残留", "逐步撤销到原稿再逐步恢复，每一步都与当时画布一致"],
    panels: [summer],
    bad: copy("deleted", "旧稿"), failure: "object_missing",
    first: [copy("aTitle", "轻装出发")], manual: { aDeck: "内部试色 · 不对外销售" },
    ops: [copy("aTitle", "从容出门")],
    expected: { aTitle: { text: "从容出门" }, aDeck: { text: "内部试色 · 不对外销售" } },
  },
];
