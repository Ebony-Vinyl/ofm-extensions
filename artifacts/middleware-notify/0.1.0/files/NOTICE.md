# Source notice

This independently written OFM API3 enhancement was informed by
`@magpie-community/gateway-notify@0.1.5` (declared MIT in package.json),
`magpie-community/plugins`, commit `d065859462647722214164d5112279815d70d0c5`,
directory `packages/notify`. The upstream files were only
read locally; no upstream runtime is imported or executed. Locally recomputed
source digests and the exact reviewed files are recorded in source.json. No
network, npm install, private credentials or browser data were used.

The OFM implementation is MIT licensed independently of the source reference.
It uses only relative static imports, pure JavaScript and explicitly injected
host services. Fixture delivery ports are not evidence of a live integration.
Production registration is NOT_CONNECTED; real upstream acceptance is NOT_RUN.

## Scope and deliberate differences

- DELIVERY_NOT_READY: upstream channels.mjs:4-20 uses unrestricted HTTP and HMAC for push channels. SDK spec.mjs:163-176 supplies no notification contribution/port, and loader.mjs:60-62,93,134 supplies no network or delivery service. OFM only delivers through an explicitly injected trusted notificationPort.send on the host factory; no production port is registered by this task. Without it, an eligible alert throws NOTIFY_NOTIFICATION_PORT_REQUIRED, never claims sent.
- No sign-in event exists in SDK spec.mjs:131-134: upstream notify.hooks.mjs:262-293 account signed-out/ending pushes cannot be subscribed to. No invented onSignIn contribution is emitted.
- Turn tracking uses trusted API3 turn-start/turn-end and optional response observation. Gateway prompt parsing, compaction matching, nested/background-agent heuristics, retry failure-hold timers and localization from upstream notify.hooks.mjs:153-258 are not equivalent host inputs. No heuristic lifecycle parity is claimed; nested/origin filtering needs trusted host context.
- No push channel secrets/URLs are accepted in plugin config and no settings page is shipped. Host-provided delivery chooses its own reviewed target and authorization. Reply text is opt-in only; default messages contain agent/project/model/duration, not reply content.
- The worker factory receives neither config nor host-derived phase metadata from loader.mjs:93,134. Production factory registration and turn event delivery remain NOT_CONNECTED; local injected-port fixtures are not live push acceptance.
