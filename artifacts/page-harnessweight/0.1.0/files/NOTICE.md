# Source and operation notice

Upstream reference: @magpie-community/page-harnessweight 0.4.1; upstream license MIT. Repository magpie-community/plugins, commit d065859462647722214164d5112279815d70d0c5, packages/page-harnessweight. Read directly from the supplied local snapshot; no network or upstream execution. Reviewed files and local source hashes are in source.json.

All code and visual design here are independently authored OFM code under the accompanying MIT LICENSE. No upstream code, dependency, icon, bundle or third-party data is copied or redistributed. Source-informed independent implementation, not a clean-room assertion.

Owner-only Agent comparison: input/cache, failure rate, median latency, in-flight status and explicitly estimated tool-definition tokens, without a request hook.

## Private host contract

createHarnessWeightHostServices({harnessReadModel,timeoutMs?}) provides services.pages.rpc({pageId,method,input},{owner:true,signal?}). Sandbox methods fail closed. Empty configuration only; no network, secrets, storage, helper or global DOM permission. Fields are allowlisted; malformed data is not cast to zero.

query({period:today|7d|30d}) -> asOf/timeZone/range/agents(id,name,calls,failed,input,output,cacheRead,cacheWrite,latencies:[ms],toolSamples:[count,bytes],inFlight,sessionDurations:[ms],protocols). Prompt=input+cacheRead+cacheWrite; fullPriceTokens=input+cacheWrite, not currency. Tool bytes/3.5 is estimated. Missing samples and zero-denominator rates are null. Session spans over 6h are excluded.

Missing ports fail closed. Stable prefixed safe errors; dispatched mutations with unconfirmed outcomes are OUTCOME_UNKNOWN, never automatically retried. Explicit CONFLICT/NOT_FOUND/TARGET_DENIED may be reported by the port. Calls have abort/timeout/cleanup; the application owns the injected port.

## Deliberate boundaries

- No hook contribution, interception, private ledger read, tool-name collection or telemetry. Host must supply approved aggregate observations.

- Host enforces period, redacts prompts/arguments/secrets, tracks session spans and expires in-flight observations.

- Package-only task: no SDK, production factory registry, default bundle or market entry changes. Real browser visual/product lifecycle acceptance NOT_RUN.

Fixtures are synthetic. Real upstream NOT_RUN; production wiring NOT_CONNECTED; real browser visual and product lifecycle acceptance NOT_RUN.
