# Source and operation notice

Upstream reference: @magpie-community/page-model-quota 0.1.0; upstream license MIT. Repository magpie-community/plugins, commit d065859462647722214164d5112279815d70d0c5, packages/page-model-quota. Read directly from the supplied local snapshot; no network or upstream execution. Reviewed files and local source hashes are in source.json.

All code and visual design here are independently authored OFM code under the accompanying MIT LICENSE. No upstream code, dependency, icon, bundle or third-party data is copied or redistributed. Source-informed independent implementation, not a clean-room assertion.

Independent historical token allowance estimator: minimum five-call rounds, median calibration, longest nested rate window, aggregate-credit replacement and exact account identity.

## Private host contract

createModelQuotaHostServices({quotaReadModel,timeoutMs?}) provides services.pages.rpc({pageId,method,input},{owner:true,signal?}). Sandbox methods fail closed. Empty configuration only; no network, secrets, storage, helper or global DOM permission. Fields are allowlisted; malformed data is not cast to zero.

query -> asOf/pools(id,accountKey,providerId,label,kind:rate|credit|aggregate|token|unsupported,durationHours,remainingPercent,resetsAt,rounds:[calls,percentDrop,models:[modelId,tokens]]). Host supplies complete exact-account historical rounds. At least 5 calls, 3-point drop, all-known tokens. Median tokens/percent times remaining percentage, split by historical model weights. Unknown pools make totalTokens:null; knownTokens is a subtotal.

Missing ports fail closed. Stable prefixed safe errors; dispatched mutations with unconfirmed outcomes are OUTCOME_UNKNOWN, never automatically retried. Explicit CONFLICT/NOT_FOUND/TARGET_DENIED may be reported by the port. Calls have abort/timeout/cleanup; the application owns the injected port.

## Deliberate boundaries

- No private history extraction, quota polling or account-name substring matching; authorized round extraction is a host requirement.

- Host classifies units and duration; no localized-label guesses. Longest rate window counts once; aggregate credit replaces credit components.

- Sparse fallback and zero-valued unknown estimates are deliberately not retained. Estimates are not guaranteed capacity or model capabilities.

- Package-only task: no SDK, production factory registry, default bundle or market entry changes. Real browser visual/product lifecycle acceptance NOT_RUN.

Fixtures are synthetic. Real upstream NOT_RUN; production wiring NOT_CONNECTED; real browser visual and product lifecycle acceptance NOT_RUN.
