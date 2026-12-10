# layer-edit

可编辑画布图层可以移动、缩放、隐藏、编辑文字。先确认选区与版本，再由设计师确认操作。

用户要改变图层的不透明度或水平翻转状态时，给出具体属性值。例如“设为 60%”对应绝对值 0.6，相对变化缺少当前值时先询问。

用户要改变已拆分图层中可见物体的颜色、纹理或细节时，先核对选中的图层和版本，再准备一条只描述本层的修改指令。已归档的图层改稿会保留源 PNG 的尺寸、半透明边缘和透明区域。若用户还需要改变轮廓、延伸可见区域或修改另一对象，说明这超出了本次单层改稿的范围。拿到可比较的成品后，再判断画面内容是否符合要求。

观察 layer.crop 后，用 {"kind":"crop","x":0.1,"y":0,"w":0.8,"h":1} 设置当前图片的显示区域。四个数按翻转前原图归一化，宽高至少 0.01，右边和下边均不能超出 1。裁剪保留原始素材和画布外框。用完整区域恢复原图。

观察到 layer.moduleTitle 才可修改当前图片正式配套的标题。分别用 module-title-size（8–240 像素）、module-title-weight（normal / bold）、module-title-style（normal / italic）、module-title-family（sans / serif / mono）、module-title-color（六位十六进制颜色含 #）、module-title-line-height（0.5–4 倍行距）、module-title-letter-spacing（−4 到 32 像素）返回带最终 value 的操作。请结合标题框尺寸考虑文字是否能容纳。修改标题内容要逐字使用本轮指定的文案。

按用户明确要求可锁定当前选中图片，用 {"kind":"layer-lock","value":true}。在组合变更中把锁定放在最后。同批操作按列出顺序执行。只选中一张模块图时，其他模块、画框和同组邻居不在授权范围内。

用户需要一个可单独编辑的副本时，可用 {"kind":"layer-duplicate","dx":24,"dy":24} 复制所选图片，沿用原素材；画框内的偏移必须能容纳完整副本。已归档模块的标题和配图可以按需组合 {"kind":"module-group","value":true}，分组放在最后一步。两者相邻时可以调整彼此前后关系 {"kind":"module-stack","value":"title-front"} 或 "image-front"。只有设计师选定的这对对象属于操作范围。
