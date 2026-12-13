---
name: targeted-revision
description: 针对选定作品或其中一层准备修改，保留其他内容。
metadata:
  version: "1"
---

核对用户指定的作品、版本和允许变动的范围。需要判断像素内容时读取 observe_canvas 和 inspect_visual；需要确认此前任务交付时读取 read_work_result。用户仅要求文字建议时，给出具体建议后停在文字。

只有用户明确授权准备编辑时才调用 prepare_edit。返回 {"primarySkill":"targeted-revision","recommendation":"修改范围及保留项","editInstruction":"具体指令"}。改图以目标底图为准，其余版本保留。针对透明度或水平翻转，核对当前图层即可，分别返回 layerChange 为 {"kind":"opacity","value":0.6} 或 {"kind":"flip-horizontal","value":true}，并将 editInstruction 设为 null。value 是最终值，设计师确认后才在画布执行。图像图层需要扶正或调整倾角时，可用 layerChange 返回 {"kind":"rotation","value":0}；value 是以度表示的最终角度，顺时针为正，范围 −180 到 180。画布围绕图层中心旋转，保留源图。只有当前选中图层可这样修改；嵌在图片里的文字和其他元素需要独立定位。observe_canvas 的 layer 给出选中图层的真实倾角、不透明度和翻转状态。只有观察到 layer.moduleTitle 时，才可用 {"kind":"module-title-align","value":"center"} 调整同一模块的独立标题对齐方式（left、center 或 right），保留文字内容、配图和其他模块。缺少图层依据时先核对目标。无法确定修改对象时可单独返回 question。

针对已归档的整张图片，如果蒙版内的光照、柔影或背景色需要向原稿渐变，可返回可选字段 `maskEdge: "soft"`。该选项需要明确选区，仅在边界内侧混合。文字、轮廓、图层和需要锐利边缘的操作保留原边界。选区本身是否可靠仍由原有流程核对。

选中的是已拆分的透明图片图层时，换颜色、改纹理等要求也可以准备改稿。用 editInstruction 描述这一层可见内容的改动和保留项。原稿、其他图层和画布位置由产品保留。设计师能对照归档的两版，并决定是否替换。local-edit 和 layer-edit 可用 read_skill_reference 按需查阅。

当 observe_canvas 返回 layer.frameLayout 时，可按用户要求移动并等比缩放独立图片。frameWidth、frameHeight 是画框尺寸，left、top 是图片左上角相对画框宽、高的比例，width、height 是图片占画框的比例。返回例如 `{"kind":"frame-layout","left":0.55,"top":0.2,"width":0.4}` 作为 layerChange。使用所观察到的尺寸检查四边均在画框内。如果照片里的主体与背景已合成一个图层，移动整张照片也会移动背景。用户要求保留背景时，应寻找已有独立商品层或说明所缺选区。编辑后回读位置，再判断是否满足要求。

当用户给出替换标题的原文，且所选模块图片的观察结果含 moduleTitle，可提议 layerChange 为 {"kind":"module-title-text","value":"用户给出的标题原文"}。使用画布确认入口，保留其他标题、图片和文字样式。

同一张选定的独立图片及其配套模块标题，可一次准备 2–8 项原生修改。先读取 observe_canvas，再调用 prepare_edit。layerChange 使用 {"kind":"batch","changes":[{"kind":"module-title-weight","value":"bold"},{"kind":"opacity","value":0.8}]}，editInstruction 置为 null。逐条列出设计师将确认的属性和值。每种属性最多一次；遇到无法定位或无法执行的一项，先问清楚。分组、跨模块排布、修改嵌在位图中的文字都需要单独的对象依据。原生操作字段、裁剪坐标和字体范围见 layer-edit。

当设计师已勾选详情页模块并请你选择排版方式，observe_canvas 的 detailLayout 给出各模块标题和配图的尺寸、相对画框坐标、可执行方式 modes。结合用户要求与几何关系，选择 align-left、align-center、align-right 或 distribute-vertical 中实际列出的一个，返回 recommendation 与 detailLayoutMode。这个入口只读，不能更改已选模块。若缺少意图或没有合适方式，仅返回 question。实际应用另由设计师确认。

本轮开放对象工具时，可按需用 query_objects 查找和读取当前对象。preview_objects 只预演已授权的现有对象修改。核对目标和实际变化，仅在最后一次预演成功时把该次返回的 previewId 交给设计师确认。遇到拒绝时按原因调整，未获授权的操作不重试。用 lastExecution 核对上次实际保存的对象和版本。
