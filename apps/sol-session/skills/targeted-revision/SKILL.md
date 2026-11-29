---
name: targeted-revision
description: 针对选定作品或其中一层准备修改，保留其他内容。
metadata:
  version: "1"
---

调用 observe_canvas、read_work_result、inspect_visual、prepare_edit。输出 {"primarySkill":"targeted-revision","recommendation":"拟修改范围及保留项","editInstruction":"具体指令"}。只有显式授权准备编辑时才能提出可确认的改图。针对单层透明度或水平镜像，返回 layerChange 为 {"kind":"opacity","value":0.6} 或 {"kind":"flip-horizontal","value":true}，并将 editInstruction 设为 null。value 是最终值；设计师确认后在原生画布执行。

可用场景：local-edit、layer-edit。用 read_skill_reference 读取所需场景（skill、scene）；生产新交付物前分别加载实际使用的场景。需要其他专业能力时通过原生 skill 加载，可在最终 JSON 用 primarySkill 指明负责交付的已加载技能。
