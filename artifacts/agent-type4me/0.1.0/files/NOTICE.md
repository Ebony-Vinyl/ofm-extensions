# Source notice

Configuration reference: @magpie-community/agent-type4me@0.1.0, licensed MIT, distributed by magpie-community. Both the locked archive SHA-512 and SHA-1 were verified before static inspection.

This package is an independent OFM implementation. No upstream runtime, application binary, icon or source file is imported, included in the runtime or executed. The upstream archive contains agent declarations and a small configuration mapping, not inference or session protocols. Product names identify interoperated applications; no affiliation is implied.

The isolated agent returns configuration plans only. Type4Me discovery, settings writes, private credential binding, access checks, atomic recovery, idempotency and platform checks require an explicitly authorized native configuration port. This port is not connected in production. See host.mjs for required port guarantees.

Type4Me is a macOS voice-input application. It uses the model identifier unchanged, shares its settings folder with Type4Me Dev, and applies changes on the next dictation. Select local-gateway mode in the application separately. Disconnect removes only model, baseURL and apiKey, preserving unrelated settings. The Magpie CLI bidirectional model-selection command is not implemented. Session-end never implicitly disconnects the application.

No dictation engine, audio transcription, CLI launch, tools or hooks are bundled. Unknown model limits, token usage and quota are not fabricated. Real upstream and native-application acceptance remain NOT_RUN. See source.json for locked provenance and exact gaps.
