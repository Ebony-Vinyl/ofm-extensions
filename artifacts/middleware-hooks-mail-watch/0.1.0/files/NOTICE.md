# Source notice

This independently written OFM API3 enhancement was informed by
`@magpie-community/hooks-mail-watch@0.1.0` (declared MIT in package.json),
`magpie-community/plugins`, commit `d065859462647722214164d5112279815d70d0c5`,
directory `packages/mail-watch`. The upstream files were only
read locally; no upstream runtime is imported or executed. Locally recomputed
source digests and the exact reviewed files are recorded in source.json. No
network, npm install, private credentials or browser data were used.

The OFM implementation is MIT licensed independently of the source reference.
It uses only relative static imports, pure JavaScript and explicitly injected
host services. Fixture delivery ports are not evidence of a live integration.
Production registration is NOT_CONNECTED; real upstream acceptance is NOT_RUN.

## Scope and deliberate differences

- DELIVERY_NOT_READY: upstream mail-watch.hooks.js:17-20,294-322 invokes a TCP/TLS SMTP client. SDK spec.mjs:163-176 and loader.mjs:60-62,93,134 provide neither SMTP nor a mail port. Host-only mailPort.send injection is an integration seam, not a registered capability. Eligible mail without it throws MAIL_WATCH_MAIL_PORT_REQUIRED; no SMTP send is asserted.
- Upstream watch.js:3-42,82-188 and digest.js:11-83 tail private gateway files and persist cursors. The worker has no filesystem (loader.mjs:60-62). OFM consumes explicitly supplied final errors/native usage events or host snapshots only; it neither reads private Magpie logs nor monitors a mailbox.
- SDK spec.mjs:131-134 has no quota/account event. Quota alerts can process a supplied UsageSnapshot on response/usage ExecuteEvents, but cannot subscribe to account-wide background quota changes. Known usage is divided by a known positive limit; unknown values are never coerced to zero.
- Digest aggregation and event-driven due checks are implemented, but no background scheduler or restart-persisted cursor/due time exists. Upstream mail-watch.hooks.js:77-164 persists and arms an independent timer; an idle host will not produce periodic mail in this package. reportHours defaults off.
- HTML/MIME rendering, SMTP presets/authentication and receipt UI are not provided. Templates are plain text with CR/LF-safe subjects and recipients. Request cleanup and session release abort matching deliveries and release request-level deduplication state only; they retain instance-wide cooldown, hourly-cap budgets and digest scheduling/rows. Only close clears all instance state. Cooldown/cap state is memory-only, so it is not durable across restarts (protocol.mjs cleanup/clear; upstream watch.js:201-250 reserves anti-flood budgets before queued delivery). Integration remains NOT_CONNECTED and real mail NOT_RUN.
