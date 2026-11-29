# OFM-MARKET-01：扩展仓同步实施计划

> **2026-11-28 工作流整理后入口**：当前目标、代码实况与断点只维护主仓 [PROJECT_STATE.md](../../../dsh-our-free-model/PROJECT_STATE.md)；执行顺序见 [DELIVERY_PLAN.md](../../../dsh-our-free-model/工程控制/OFM-MARKET-01/DELIVERY_PLAN.md)，规则见本仓 [AGENTS.md](../../AGENTS.md)。本页以下阶段同步、旧数量和恢复要求保留为历史；其中“AutoClaw缺构建文件”“19个目录”“先全量发现闭合”和“每步同步多表”等描述不再指导当前开发。完整目标范围与真实验收标准继续保留，不再维护本仓第二份实时快照。

> **2026-11-28最新代码核对后**：候选源码、工厂登记、默认bundle和正式registry分别计数；真实最新集合只维护主仓状态，不在本仓复制第二份。JoyCode、Qoder/Trae/Zen Free、HTTP2、用量/hooks、可选工作台及打包已有新落盘，本页旧缺项不能用作重新创建任务。新会话入口见 [START_NEXT_SESSION.md](../../../dsh-our-free-model/START_NEXT_SESSION.md)，[NEXT_MODEL_PROMPT.md](../../../dsh-our-free-model/NEXT_MODEL_PROMPT.md)仅在用户明确要求后用于实施；文档整理不自动启动业务开发。

状态：**用户已指示执行，候选实现进行中；尚无全量实施 PASS**。当前新增范围账本/来源捕获、共享 SDK、发现分类及制品构建模块，并已将 validator 接入共享 parser；现有正式 registry 仍是旧17包索引，签名和生产分发尚未切换。接手时先读主仓 [当前交接快照](../../../dsh-our-free-model/工程控制/OFM-MARKET-01/HANDOFF.md) 和 [实施记录](../../../dsh-our-free-model/工程控制/OFM-MARKET-01/EXECUTION.md)，区分候选文件、已通过的局部机制测试与真实行为未验项。未经用户指示不向远端提交或发版。

主计划位于主仓 `工程控制/OFM-MARKET-01/00_README.md`。并列检出可打开 [主计划入口](../../../dsh-our-free-model/工程控制/OFM-MARKET-01/00_README.md)、[渠道映射](../../../dsh-our-free-model/工程控制/OFM-MARKET-01/CHANNEL_MATRIX.md)、[任务清单](../../../dsh-our-free-model/工程控制/OFM-MARKET-01/TASK_LIST.md) 和 [交付标准](../../../dsh-our-free-model/工程控制/OFM-MARKET-01/DELIVERY_STANDARD.md)。本文件保留本仓可独立阅读的责任和标准；精确任务依赖与状态由主计划统一管理。

## 1. 必须同步交付的范围

20 个仅是主插件默认内置包数量，不能作为本仓实现上限。冻结社区 registry 的 139 条中，排除 2 个用户指定族包，其余 **137 个条目全部建立任务**：56 个 provider 包、25 middleware、32 Agent、8 tools、16 page。主插件内置其中 20 个 provider 包，其余 117 个条目市场分发；同一个内置包也可以在市场更新。

AutoClaw、商汤小浣熊 Raccoon 必须在默认 20；SenseNova Token Plan 单独保留。全部地区、套餐、账号方式和混合贡献完整适配。另有原生预设/订阅、合作方、模型目录与 618 条第三方发现记录，按实际贡献去重后追加实现任务，不能因不在 139 条 registry 中被遗漏。

排除 WorkBuddy/WorkBuddy AI/CodeBuddy、Huawei/MaaS/ModelArts/CodeArts/OfficeAce/AgentArts 与可识别别名/迁移链；混合包只排除对应贡献。旧数据保留停用、导出、清理路径。

## 2. 唯一包源与宿主契约

- 本仓 `packages/<canonical-id>/**` 是渠道、增强、工具、页面、Agent 的唯一手写包源；共享纯逻辑在 `lib/**`，构建形成可审查制品。
- 主仓 `packages/plugin-sdk/**` 是 API 3/schema/类型/规范化和测试向量的唯一权威。本仓锁其制品与摘要，不再维护另一套语义不同的 parser；兼容旧 v1/v2。
- 构建不可变版本包，列代码、UI、WASM、文本、依赖、LICENSE/NOTICE 与摘要。主仓通过包锁选择恰好 20 包，同版本内置/市场代码资源摘要一致。
- 多文件、完整认证/多账号、动态模型、流、usage/签到/actions、工具/页面/Agent/hooks、依赖和权限进入新契约；只增加 manifest 字段不算完成。

OFM 原生包独立实现，不能靠动态导入 Magpie 上游业务达到功能。现有 companion 直接加载上游的能力逐项替换，完成后退出生产依赖。特殊本机能力可走 OFM 自己的可信助手，不能强制下载 Magpie。

## 3. 本仓主要工作

| 工作 | 本仓拟改域 | 交付标准 |
|---|---|---|
| API/格式 | schema、validator、sdk lock、契约测试、模板、开发文档 | 与主仓 SDK 对同样本同判；旧包兼容 |
| 包构建 | build-packages/build-artifacts/build-registry、资源闭包、依赖锁 | 可复现、不可变、多文件，真实许可随包 |
| 全部 provider | C001–C056 对应包目录 | 逐 provider/地区/认证/模型/能力实际对照通过 |
| 全部其他贡献 | X001–X081 对应包目录 | 实际工具/Agent/页面/增强可用，逐源功能有去向 |
| 原生/目录 | catalog/presets、partners、models | 全部准入预设/订阅/来源能力对齐，不混算数量 |
| 第三方发现 | 源身份、分类、compat 原包夹具、新增包 | 全部实际可运行渠道与贡献闭合，未知不忽略 |
| 来源与许可 | docs/upstream、包 NOTICE/清单 | 研究/依赖/保留/独立实现关系真实，不冒称全部原创 |
| 两仓集成 | CI、registry、签名流程、模板/说明 | 同 candidate/契约/包摘要，保留既有信任链 |

包作者只改自己目录；公共 lib、SDK、registry 与 workflow 由集成人串行处理。本仓与主仓分别提交。现有签名/发布规则保持，不因本计划自动发版。

## 4. 验收入口

本仓目前没有 package.json。已有入口：

```powershell
node --experimental-vm-modules --test tests/community.test.mjs tests/runtime.test.mjs
node scripts/validate.mjs --check
node tests/host-integration.mjs <主仓路径> <私有配置路径>
bun tests/upstream-smoke.mjs <私有配置路径>
```

host-integration 的合成模型和 upstream-smoke 的 fetch 替身不能作为真实提供商证据。

统一选择器已实现；制品检查器正在实现，以 `--list` 和实际命令结果为准，不能从命令清单推断测试已通过：

```powershell
node scripts/check-packages.mjs --list
node scripts/check-packages.mjs --package <canonical-id> --host-root ../dsh-our-free-model
node scripts/check-packages.mjs --all --host-root ../dsh-our-free-model
node scripts/build-artifacts.mjs --check
```

每包通过契约、故障、实际宿主与真实对照。主仓最终聚合还验证市场下载安装更新回滚、账号迁移、工具/多模态/额度、浏览器动作、性能、来源和无 Magpie 干净安装。

同账号、同环境、同操作 Magpie 成功时，OFM 必须等价成功；失败修复重测。缺凭据记 NOT_RUN，不删除任务，不算 PASS。所有必需项完成、两仓制品一致并经前台独立复跑后才可宣称全量交付。

## 历史实施同步（2026-11-28，第二阶段）

以下保留原同步记录和证据位置，不是当前状态或操作指令；旧测试结论仅适用于原版本，重复复跑/多表同步规则已由两仓AGENTS取代。当前缺项和结果只看主仓PROJECT_STATE。

主仓 F00—F08、F13/F14、F24—F26、C030 和 D01 正在实施，完整任务尚无 PASS。当前共享 SDK 锁摘要为 `794fdeda3190d3a61f801585d835956bfc75cf9cfdfb1e6c0d049d10ed64a246`。前台独立复跑 SDK103、runtime37、auth70、transport29、F05此前30、F07来源25、F08安装33、F13桥32、F14下载35、F24助手38项机制测试通过。最新宿主已实际连接本仓签名来源 → 同源F06 verifier → F08 → F02，定向验证安装/更新/回滚/恢复内置及重启；当前新增审查修复仍须复跑。以上均不代表真实137包、内置20、发现追加包或最终安装包已交付。

两仓 verifier 使用同一份权威字节：本仓 `scripts/artifact-lib` 与锁定SDK复制到主仓consumer，运行产品无须兄弟checkout；由主仓 `scripts/sync-artifact-verifier.mjs --check` 核对。当前F06套件43项前台并行运行超时，审查代理原120秒单跑43/43仅剩175毫秒余量；正等价减少重复FS祖先扫描，不增加超时或弱化路径检查，改变后须重新生成consumer锁并由前台复跑。

新增 `dependency-audit.json`：137包/3341文件、额外12个节点1110文件；2071依赖边中12份字节已验、2059未闭合，完整依赖闭包0。新增 `capability-audit.json`：17953源码/声明候选、22422待审用例，native100、discovery618及最新变化独立保留；全部语义冻结与真实行为仍为0。能力工具子智能体20攻击fixture通过，前台重算待跑；不能用候选用例数量替代逐包语义或真实验收。

C030已开始raccoon0.1.15三种认证/动态模型/额度的语义审查；包业务尚未实现。F25独立审查确认取消登录后仍提交、删除后凭据复活、入门取消泄漏计划、Agent创建不受close所有权四项缺陷；前台已写修复和回归，未提前记PASS。最新F26前台37项中35通过2资源用例超时取消，失败记录保留，后续按OS资源窗口串行定位重跑。正式inventory仍为FAIL。生产registry/签名/包版本未改动，未执行Git暂存/提交/推送或发布。详见主仓 `工程控制/OFM-MARKET-01/EXECUTION.md`。

## 历史验收同步（2026-11-28 13:03 +08）

主仓现行快照、范围约束、证据摘要与下一步以 [最新开发验收计划](../../../dsh-our-free-model/工程控制/OFM-MARKET-01/DEVELOPMENT_ACCEPTANCE_PLAN.md) 和 [当前执行总账](../../../dsh-our-free-model/工程控制/OFM-MARKET-01/EXECUTION.md) 为准。本节更新旧执行记录，不撤销 `.verify/` 中的历史报告。

- F06 前台最新 artifacts 选择器 60/60、`rc=0`；SDK 同步核对 18 文件、`rc=0`，SDK digest `794fdeda3190d3a61f801585d835956bfc75cf9cfdfb1e6c0d049d10ed64a246`。旧 43 项并行超时已有后续完整机制复跑，不再作为当前局部门结果；全量20包/最终制品/正式 profile 与签名仍未验收。
- F03 74/74、F05 31/31、F08 33/33、F25 11/11、F26 37/37 均为前台局部机制 fixtures。F26 最新前台报告为主仓 `.verify/ofm-market-01/2026-11-28T04-12-14-393Z-c2a085a9/report.json`，无 skip/cancel；真实渠道行为仍 NOT_RUN。
- F00 inventory 99/99 机制检查但聚合 FAIL；D01 最新 closure 10 项中 5 项失败。发现数据已按冻结输入本地重算，修正 `DISC-0370/0588.familyIdentity` 与 proposal `analysisDigest`；618 条发现、535 unresolved、747 未登记提案、599 未执行行为检查及0条真实记录闭合继续保留。
- C030 Raccoon 的 package selector 有 15 项机制检查，但 `REQUIRED_EVIDENCE_NOT_RUN` 令聚合 FAIL；OFM artifact digest `615cef5749ffe39297866eeb57f3829bdcd260beceee092f17be59372411ae41`，源匹配11/11；产品候选0.1.0与上游参考0.1.15须分别记录。真实登录、生成、额度/签到及内置/市场验收 NOT_RUN。
- C033 AutoClaw 包 fixtures 40/40，但 required acceptance 仍聚合 FAIL；真实 OAuth/SMS/Google/z.ai 登录、刷新、生成、动态模型、额度/签到 NOT_RUN。构建输入 `ofm-plugin.json` 和 `ofm-build.json` 缺失，补齐前无法形成与 Raccoon 同样的候选 artifact 闭包。
- 正式 registry 仍有17项，包目录19个；AutoClaw/Raccoon 均未登记，registry/signature 未切换。不得从本地候选文件推断生产市场可安装。

所有新的报告、hash、工作区保护和后续顺序均记在主仓 `工程控制/OFM-MARKET-01/HANDOFF.md`、`ACCEPTANCE.md` 与任务卡中。fixture PASS 只证明其运行的机制范围，不是实际渠道行为或全量交付 PASS。

## 历史阶段同步与中断恢复（已由主仓AGENTS取代）

下个执行模型不得把阶段报告当作结项。每完成一个独立工作单元或遇到失败/阻塞/摘要变化，就更新主仓对应 task card、`ACCEPTANCE.md` 与 `EXECUTION.md`；阶段门改变、长命令状态改变及上下文/服务中断前立即刷新 `HANDOFF.md`，记录当前任务、最后完成工作单元、在跑命令/进程（或 `none`）、日志/摘要、阻塞和下一安全动作。中断后先检查命令/进程及产物是否已完成，不得盲目重复写操作；从原任务继续，并按照主仓 [计划第 11 节](../../../dsh-our-free-model/工程控制/OFM-MARKET-01/DEVELOPMENT_ACCEPTANCE_PLAN.md#11-持续执行阶段同步与中断恢复强制) 的恢复协议处理。只有主计划最终退出门全通过才算交付完成。
