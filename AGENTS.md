# OFM extension delivery

本仓与 `../dsh-our-free-model` 共同交付 OFM 产品，Git 历史独立。

- 工作与恢复规则使用 [主仓 AGENTS](../dsh-our-free-model/AGENTS.md)。
- 最新产品目标、已有候选与当前断点只记录在 [PROJECT_STATE.md](../dsh-our-free-model/PROJECT_STATE.md)。
- 当前顺序使用 [DELIVERY_PLAN.md](../dsh-our-free-model/工程控制/OFM-MARKET-01/DELIVERY_PLAN.md)；本仓旧同步计划和任务卡供范围/契约查证，不再各自维护实时状态。
- 包源码在 `packages/<id>/`，SDK 权威在主仓 `packages/plugin-sdk/`。先检查已有实现，避免重建同一包或复制另一套 parser。
- 包存在、fixture 通过、制品可构建、实际宿主可加载、真实上游可用分别报告。不得用本地目录或旧 registry 的签名声称新包已可安装。
- 候选源码、主仓工厂表、默认锁定bundle与正式registry是不同集合；先核当前包在哪一层。新增工厂不代表已进bundle；同名旧制品不自动获得新源码能力。主仓正常运行消费锁定制品，显式扩展源码路径只用于开发构建。
- 接续优先补已有包的实际消费者/端口/资源闭包，不根据旧任务卡重建。无host工厂的贡献按其实际合同集成（例如PowerContext请求桥），不能机械登记不存在的工厂。源码完成、运行依赖NOT_READY与真实上游NOT_RUN分别写清。
- 当前用户仅要求文档整理时，只更新适用文档，不据历史开发提示自动修改包、SDK、制品或registry。旧代理归属先确认是否仍活动；不擅停其它会话，不把历史任务标成当前运行。
- 保留未提交工作。不因文档整理暂存/提交/推送、修改正式 registry/signature 或发布；后续按用户授权和现有签名流程操作。
