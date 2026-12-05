# Source notice

Reference: @magpie-community/page-day-card 0.3.5, upstream license **MIT**, packages/day-card/ at commit d065859462647722214164d5112279815d70d0c5. Task X044. Local source only, no network.

Independent studied-source reimplementation, not a clean-room claim. No upstream program code, algorithm implementation, UI bundle, stylesheet, icon, photo, font, vendored SDK or launcher is copied or redistributed. All OFM code and visual layout are new and licensed under the accompanying MIT LICENSE.

## Explicit host contract

createDayCardHostServices({dayUsage,images?,timeoutMs?}): dayUsage.read({from:date|all,to:date},{signal})->{asOf,today,timeZone,historyComplete,totals,agents:[{id,name,totals,models:[{id,totals}]}],days:[{date,calls,tokens}]}; totals={calls,errors,tokens:{input,output,cacheRead,cacheWrite},costs:[{currency,amount}],unknownCostCalls}. images.export({action,mimeType,dataUrl,filename},{signal})->{completed:true}; host validates PNG bytes and output.

services.pages.rpc({pageId,method,input},{owner:true,signal?}) is the only page data interface. Page owns only its isolated document and transferred MessagePort. No vault, public DOM, local config or other package data access. Inputs/prototypes are validated; errors sanitized; cancellation and close abort pending work.

Private settings: read({signal})->{revision,value}; compareAndSwap(expectedRevision,value,{signal})->{revision:expectedRevision+1}. Owner/package-scoped atomic abort-aware commits are required. Never commit after abort.

## Differences and integration gaps

- Local package.json 0.3.5 and NOTICE say MIT, not the AGPL-3.0 warning in the task. No upstream code or bundled assets copied regardless of discrepancy.
- New canvas layout; no upstream custom backgrounds, photos, logos, typefaces or receipt design. Export requires owner image port. Incomplete history yields unknown streak and baseline. Currencies stay separate.
- Package-only scope: host registration, ports, SDK, registry, default bundle and real product lifecycle integration not changed.

Fixtures and VM loading do not prove real upstream or product availability. Both remain NOT_RUN.
