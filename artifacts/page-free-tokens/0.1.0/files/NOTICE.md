# Source and operation notice

Upstream reference: @magpie-community/page-free-tokens 0.1.3; upstream license MIT. Repository magpie-community/plugins, commit d065859462647722214164d5112279815d70d0c5, packages/free-tokens. Read directly from the supplied local snapshot; no network or upstream execution. Reviewed files and local source hashes are in source.json.

All code and visual design here are independently authored OFM code under the accompanying MIT LICENSE. No upstream code, dependency, icon, bundle or third-party data is copied or redistributed. Source-informed independent implementation, not a clean-room assertion.

Official-provider token offers from a host-authorized snapshot, grouped into configured, setup-needed or no plugin, with explicit unknown state and AIHOT attribution.

## Private host contract

createFreeTokensHostServices({freeTokensReadModel,timeoutMs?}) provides services.pages.rpc({pageId,method,input},{owner:true,signal?}). Sandbox methods fail closed. Empty configuration only; no network, secrets, storage, helper or global DOM permission. Fields are allowlisted; malformed data is not cast to zero.

query -> asOf/source(state:fresh|stale|unavailable,fetchedAt:epochMs|null)/deals(id,title,provider,official,kind,detail,url,expiresAt,packageId,installed,signedIn). Host verifies official identity/terms. installed/signedIn can be null. Only official:true rows are shown; public HTTPS links are displayed as text.

Missing ports fail closed. Stable prefixed safe errors; dispatched mutations with unconfirmed outcomes are OUTCOME_UNKNOWN, never automatically retried. Explicit CONFLICT/NOT_FOUND/TARGET_DENIED may be reported by the port. Calls have abort/timeout/cleanup; the application owns the injected port.

## Deliberate boundaries

- No AIHOT data, markdown fixture, icon or mapping table is copied or redistributed; fixtures are newly authored synthetic offers.

- Upstream author authorization is not presumed to grant OFM rights. Host-authorized personal/local data and any required source-owner permission are prerequisites. This package neither fetches, proxies, mirrors nor polls third-party data.

- No automatic claims, installation, login or fabricated money/claimed totals.

- Package-only task: no SDK, production factory registry, default bundle or market entry changes. Real browser visual/product lifecycle acceptance NOT_RUN.

Fixtures are synthetic. Real upstream NOT_RUN; production wiring NOT_CONNECTED; real browser visual and product lifecycle acceptance NOT_RUN.
