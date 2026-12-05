# Source and operation notice

Upstream reference: @magpie-community/page-window-warmup 0.1.6; upstream license MIT. Repository magpie-community/plugins, commit d065859462647722214164d5112279815d70d0c5, packages/window-warmup. Read directly from the supplied local snapshot; no network or upstream execution. Reviewed files and local source hashes are in source.json.

All code and visual design here are independently authored OFM code under the accompanying MIT LICENSE. No upstream code, dependency, icon, bundle or third-party data is copied or redistributed. Source-informed independent implementation, not a clean-room assertion.

Owner-only warmup schedule page with explicit quota-consumption consent, concrete account targets, fixed hi and 16 output tokens, revision checks and honest uncertain outcomes.

## Private host contract

createWindowWarmupHostServices({warmup,timeoutMs?}) provides services.pages.rpc({pageId,method,input},{owner:true,signal?}). Sandbox methods fail closed. Empty configuration only; no network, secrets, storage, helper or global DOM permission. Fields are allowlisted; malformed data is not cast to zero.

query -> asOf/revision/targets(id,label,models,windows)/tasks/runs; save(expectedRevision,task) -> revision+1/identical task; remove(expectedRevision,taskId) -> revision+1/removed; run(taskId,requestId,message:hi,maxOutputTokens:16) -> matching ids/state/at/modelId. task: id/name/enabled/targetId/modelId/trigger. trigger: every(hours:1..168,anchor:epochMs), daily(time:HH:MM,timeZone:IANA), window(windowId). Save/run require consent:true at page RPC.

Missing ports fail closed. Stable prefixed safe errors; dispatched mutations with unconfirmed outcomes are OUTCOME_UNKNOWN, never automatically retried. Explicit CONFLICT/NOT_FOUND/TARGET_DENIED may be reported by the port. Calls have abort/timeout/cleanup; the application owns the injected port.

## Deliberate boundaries

- Durable scheduler is NOT_READY until a host port is connected; the page does not run autonomous timers.

- Host must persist rule/attempt receipts atomically, enforce exact accounts, reset+30s grace, DST policy, no overlap, one missed-occurrence catchup, same-reset deduplication, no retry of unknown outcomes and host-shutdown stop.

- Sending spends quota and does not prove a subscription window opened. No account/model visibility or idle-reset heuristics are guessed here.

- Package-only task: no SDK, production factory registry, default bundle or market entry changes. Real browser visual/product lifecycle acceptance NOT_RUN.

Fixtures are synthetic. Real upstream NOT_RUN; production wiring NOT_CONNECTED; real browser visual and product lifecycle acceptance NOT_RUN.
