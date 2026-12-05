# Source notice

Reference: @magpie-community/page-feishu-sidebar 0.1.0, upstream license **MIT**, packages/feishu-sidebar/ at commit d065859462647722214164d5112279815d70d0c5. Task X046. Local source only, no network.

Independent studied-source reimplementation, not a clean-room claim. No upstream program code, algorithm implementation, UI bundle, stylesheet, icon, photo, font, vendored SDK or launcher is copied or redistributed. All OFM code and visual layout are new and licensed under the accompanying MIT LICENSE.

## Explicit host contract

createFeishuSidebarHostServices({timeoutMs?}): link.create({address})->{address,link}. No data reader, storage, network or external navigation.

services.pages.rpc({pageId,method,input},{owner:true,signal?}) is the only page data interface. Page owns only its isolated document and transferred MessagePort. No vault, public DOM, local config or other package data access. Inputs/prototypes are validated; errors sanitized; cancellation and close abort pending work.

Private settings: read({signal})->{revision,value}; compareAndSwap(expectedRevision,value,{signal})->{revision:expectedRevision+1}. Owner/package-scoped atomic abort-aware commits are required. Never commit after abort.

## Differences and integration gaps

- No destination request or reachability verification. Requires only standard page RPC, no data/network/storage capability.
- Explicit loopback HTTP authority only; numeric shorthand is rejected before normalization. No upstream source or assets.
- Package-only scope: host registration, ports, SDK, registry, default bundle and real product lifecycle integration not changed.

Fixtures and VM loading do not prove real upstream or product availability. Both remain NOT_RUN.
