# Source notice

Reference: @magpie-community/page-chat 0.1.15, upstream license **MIT**, packages/chat/ at commit d065859462647722214164d5112279815d70d0c5. Task X047. Local source only, no network.

Independent studied-source reimplementation, not a clean-room claim. No upstream program code, algorithm implementation, UI bundle, stylesheet, icon, photo, font, vendored SDK or launcher is copied or redistributed. All OFM code and visual layout are new and licensed under the accompanying MIT LICENSE.

## Explicit host contract

createChatHostServices({modelCatalog,library,chatEngine,settings,timeoutMs?}): modelCatalog.list({signal})->[{id,name,images?,contextWindow?}]; library.read({signal})->{instructions:[{id,title,content}],skills:[{id,title,content}],mcp:[{id,title}]}; chatEngine.execute({requestId,modelId,messages,system,mcpIds,maxToolRounds:8},{signal})->async finite native text/reasoning/tool/finish/error events. Exactly one terminal and no silent EOF. settings value={conversations:[]}.

services.pages.rpc({pageId,method,input},{owner:true,signal?}) is the only page data interface. Page owns only its isolated document and transferred MessagePort. No vault, public DOM, local config or other package data access. Inputs/prototypes are validated; errors sanitized; cancellation and close abort pending work.

Private settings: read({signal})->{revision,value}; compareAndSwap(expectedRevision,value,{signal})->{revision:expectedRevision+1}. Owner/package-scoped atomic abort-aware commits are required. Never commit after abort.

## Differences and integration gaps

- Requires native modelCatalog, authorized library, chatEngine and private CAS settings ports. No gateway-key file, vault, local config, stdio spawning or localhost service. Engine authorizes selected MCP tools with max 8 rounds.
- Finite native event stream is buffered until valid finish and EOF. Progressive UI streaming, LaTeX/Markdown, EPUB and upstream visual assets are not included. Data images only; no remote image URLs. Max 50 conversations and 80 messages each.
- Package-only scope: host registration, ports, SDK, registry, default bundle and real product lifecycle integration not changed.

Fixtures and VM loading do not prove real upstream or product availability. Both remain NOT_RUN.
