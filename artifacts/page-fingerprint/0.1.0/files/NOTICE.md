# Source notice

Reference: @magpie-community/page-fingerprint 0.2.3, upstream license **MIT**, packages/fingerprint/ at commit d065859462647722214164d5112279815d70d0c5. Task X045. Local source only, no network.

Independent studied-source reimplementation, not a clean-room claim. No upstream program code, algorithm implementation, UI bundle, stylesheet, icon, photo, font, vendored SDK or launcher is copied or redistributed. All OFM code and visual layout are new and licensed under the accompanying MIT LICENSE.

## Explicit host contract

createFingerprintHostServices({bank,modelCatalog,sampler,settings,timeoutMs?}): bank.status/refresh({signal})->{available,version}; bank.read({signal})->{version,challenges:[{id,prompt,expectedCount}],references:[{modelId,vector}]}; sampler.sample({modelId,challenge},{signal})->{modelId,complete,text}. Host attests actual route modelId; never echo requested ID if unknown. modelCatalog.list({signal})->[{id,name}]. settings value={runs:[]}.

services.pages.rpc({pageId,method,input},{owner:true,signal?}) is the only page data interface. Page owns only its isolated document and transferred MessagePort. No vault, public DOM, local config or other package data access. Inputs/prototypes are validated; errors sanitized; cancellation and close abort pending work.

Private settings: read({signal})->{revision,value}; compareAndSwap(expectedRevision,value,{signal})->{revision:expectedRevision+1}. Owner/package-scoped atomic abort-aware commits are required. Never commit after abort.

## Differences and integration gaps

- No vendored lmfpd-sdk or downloader. Trusted bank port supplies exactly three versioned shared numeric challenges and compatible reference vectors; bank.refresh is explicit only. Automatic upstream bank compatibility is NOT_READY.
- Independent normalized L1 metric and strict JSON numeric replies intentionally differ from upstream statistical analysis; no probability or identity proof. Buffered results, 25-run private CAS history, named cancellation. Account pinning and provider-menu action not reproduced.
- Package-only scope: host registration, ports, SDK, registry, default bundle and real product lifecycle integration not changed.

Fixtures and VM loading do not prove real upstream or product availability. Both remain NOT_RUN.
