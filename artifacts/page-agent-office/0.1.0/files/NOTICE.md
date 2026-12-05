# Source notice

Reference: @magpie-community/page-agent-office 0.3.6, upstream license **MIT**, packages/agent-office/ at commit d065859462647722214164d5112279815d70d0c5. Task X048. Local source only, no network.

Independent studied-source reimplementation, not a clean-room claim. No upstream program code, algorithm implementation, UI bundle, stylesheet, icon, photo, font, vendored SDK or launcher is copied or redistributed. All OFM code and visual layout are new and licensed under the accompanying MIT LICENSE.

## Explicit host contract

createAgentOfficeHostServices({activity,allowText:false,timeoutMs?}): activity.read({includeText,showDone,showIdle,agent,since},{signal})->{asOf,sessions:[{id,agent,phase,modelId,updatedAt,tokensToday,turnsToday,contextTokens,contextWindow,task?,reply?}]}; explicit status and null unknown counts.

services.pages.rpc({pageId,method,input},{owner:true,signal?}) is the only page data interface. Page owns only its isolated document and transferred MessagePort. No vault, public DOM, local config or other package data access. Inputs/prototypes are validated; errors sanitized; cancellation and close abort pending work.

Private settings: read({signal})->{revision,value}; compareAndSwap(expectedRevision,value,{signal})->{revision:expectedRevision+1}. Owner/package-scoped atomic abort-aware commits are required. Never commit after abort.

## Differences and integration gaps

- Activity port supplies explicit owner-authorized snapshots; local scanners, process inspection, terminal jump, remote discovery and hook registration are NOT_READY.
- Independent 2D status rooms replace Three.js/11-scene WebGL and ISO renderers. No upstream assets. Text needs owner includeText AND trusted allowText. No paths, raw commands or credentials; excluded vendor families remain excluded.
- Package-only scope: host registration, ports, SDK, registry, default bundle and real product lifecycle integration not changed.

Fixtures and VM loading do not prove real upstream or product availability. Both remain NOT_RUN.
