# Source and operation notice

Upstream reference: @magpie-community/page-usage-board 0.1.2; upstream license MIT. Repository magpie-community/plugins, commit d065859462647722214164d5112279815d70d0c5, packages/page-usage-board. Read directly from the supplied local snapshot; no network or upstream execution. Reviewed files and local source hashes are in source.json.

All code and visual design here are independently authored OFM code under the accompanying MIT LICENSE. No upstream code, dependency, icon, bundle or third-party data is copied or redistributed. Source-informed independent implementation, not a clean-room assertion.

Owner-only quota expiry cards, daily and 24-hour token/cache charts and provider totals, keeping gateway accounting separate from optional remote attribution.

## Private host contract

createUsageBoardHostServices({usageBoardReadModel,timeoutMs?}) provides services.pages.rpc({pageId,method,input},{owner:true,signal?}). Sandbox methods fail closed. Empty configuration only; no network, secrets, storage, helper or global DOM permission. Fields are allowlisted; malformed data is not cast to zero.

query({period:today|7d|30d}) -> asOf/timeZone/range/gateway(calls,errors,input,output,cacheRead,cacheWrite,costs:[currency,amount])/providers(id,calls,input,output,cacheRead,cacheWrite)/days(day,providerId,tokens)/hourly(at,input,cacheRead)/quotas(subscriptionId,accountId,label,providerId,used,limit,unit,resetsAt)/remote(state:disabled|ready|error|unknown). Nullable counts remain null; range.to equals asOf.

Missing ports fail closed. Stable prefixed safe errors; dispatched mutations with unconfirmed outcomes are OUTCOME_UNKNOWN, never automatically retried. Explicit CONFLICT/NOT_FOUND/TARGET_DENIED may be reported by the port. Calls have abort/timeout/cleanup; the application owns the injected port.

## Deliberate boundaries

- No private ledger/config/vault or remote URL is opened. Host handles caller filtering, probe removal and authorized optional remote aggregation.

- Stable subscription/account identities must already be canonical and unique. No display-name deduplication or alias guessing.

- No raw-request account drilldown, heatmap, TTFT remote panel or ECharts dependency. Costs remain separate by currency and are host accounting, not actual payments.

- Package-only task: no SDK, production factory registry, default bundle or market entry changes. Real browser visual/product lifecycle acceptance NOT_RUN.

Fixtures are synthetic. Real upstream NOT_RUN; production wiring NOT_CONNECTED; real browser visual and product lifecycle acceptance NOT_RUN.
