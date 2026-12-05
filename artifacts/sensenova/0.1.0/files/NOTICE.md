# 来源与独立实现声明

协议事实参考 `@magpie-community/opencode-sensenova-auth@0.2.6`，其 package.json 声明 MIT；来源 magpie-community/plugins 的 packages/sensenova，commit d065859462647722214164d5112279815d70d0c5。

OFM Extensions contributors 独立实现本包的认证状态机、模型/额度 DTO、请求校验与宿主端口契约，未复制上游实现、未导入上游运行时、未联网取材。保留上游作者及贡献者的来源署名。包内不读取上游或私人账号库，不在沙箱内调用 Node、网络或系统加密；凭据保管由 OFM 私有 vault 负责。

这是非官方兼容包，不隶属于商汤。浏览器登录默认会在用户账号上复用或创建 Token Plan API Key；启用 prune_old_keys 后，仅清理本机同账号前缀下已知创建时间的旧 Key，保留最新两个与当前/新建 Key。已满20 Key 时不会先删除来腾空间。关闭创建选项可只登录积分池。

本地上游实际身份是 SenseNova Token Plan，provider id 为 sensenova-token-plan，并不是另一独立包 raccoon 的 xiaohuanxiong.com 网页协议。source.json 记录宿主缺口、上游注释/实现差异与语义边界。真实上游验收 NOT_RUN，生产接线 NOT_CONNECTED。
