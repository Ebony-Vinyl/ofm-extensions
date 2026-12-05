# Source notice

Reference: @magpie-community/page-amp-usage 0.1.2, upstream license **MIT**, packages/amp-usage/ at commit d065859462647722214164d5112279815d70d0c5. Task X043. Local source only, no network.

Independent studied-source reimplementation, not a clean-room claim. No upstream program code, algorithm implementation, UI bundle, stylesheet, icon, photo, font, vendored SDK or launcher is copied or redistributed. All OFM code and visual layout are new and licensed under the accompanying MIT LICENSE.

## Explicit host contract

createAmpUsageHostServices({ampUsage,usageImporter?,timeoutMs?}): ampUsage.read({from,to},{signal})->{asOf,records:[{id,at,modelId,input,output,cacheRead,cacheWrite}],issues?:[{code,count}]}; usageImporter.import({source:amp,records,duplicatePolicy:reject-revisions},{signal})->{accepted,duplicates,rejected}. Stable IDs and abort-aware atomic dedup are host obligations.

services.pages.rpc({pageId,method,input},{owner:true,signal?}) is the only page data interface. Page owns only its isolated document and transferred MessagePort. No vault, public DOM, local config or other package data access. Inputs/prototypes are validated; errors sanitized; cancellation and close abort pending work.

Private settings: read({signal})->{revision,value}; compareAndSwap(expectedRevision,value,{signal})->{revision:expectedRevision+1}. Owner/package-scoped atomic abort-aware commits are required. Never commit after abort.

## Differences and integration gaps

- Amp CLI/cloud/local-thread collectors, ledger/message reconciliation, settle checkpoints and cross-system duplicate evidence require reviewed owner-scoped ampUsage and usageImporter ports; no file scan, CLI, server or daemon is included.
- Only explicit confirmed sync; importer must atomically deduplicate stable IDs across restarts and reject revised accepted records. Amp credits are not money. UTC grouping differs from local-time upstream grouping.
- Package-only scope: host registration, ports, SDK, registry, default bundle and real product lifecycle integration not changed.

Fixtures and VM loading do not prove real upstream or product availability. Both remain NOT_RUN.
