# 来源与独立实现声明

参考 `@magpie-community/opencode-doubao-work-auth@0.1.17`（其 package.json 声明 MIT），来自 magpie-community/plugins 的 packages/doubao-work，commit d065859462647722214164d5112279815d70d0c5。

本包仅依据本地源码中的协议、桌面交互顺序、模型命名、额度与签到语义独立实现。未复制上游实现、未导入上游运行时、未读取 Magpie 或用户日常浏览器凭据、未联网取材。上游作者及贡献者的来源署名在此保留；本包代码版权归 OFM Extensions contributors。

这是非官方兼容包，不隶属于 ByteDance / Doubao。豆包工作不是模型 API，而是云端 agent；每次请求新建云电脑任务，文本化工具交互可能与原生模型行为不同。停止读取不等于停止上游任务。桌面能力必须由受控宿主端口提供，绝不以普通用户 profile 代替独立窗口。实现和验收边界见 source.json；真实上游验收 NOT_RUN，生产接线 NOT_CONNECTED。
