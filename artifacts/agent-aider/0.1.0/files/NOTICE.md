# Source notice

Configuration reference: @magpie-community/agent-aider@0.1.1, licensed MIT, distributed by magpie-community. The locked archive SHA-512 and SHA-1 were both verified before static inspection.

This package is an independent OFM implementation. No upstream runtime, application binary, icon or source file is imported, included in the runtime or executed. The upstream archive contains agent declarations and a small configuration mapping, not inference or session protocols. Product names identify interoperated applications; no affiliation is implied.

The isolated agent returns configuration plans only. Aider discovery, settings writes, private credential binding, access checks, atomic recovery, idempotency and platform checks require an explicitly authorized native configuration port. This port is not connected in production. See host.mjs for the required port guarantees.

Aider uses the openai/ model prefix and reads settings on startup. Restart after changes. The host must preserve YAML comments and unrelated fields, retain private backups and restore original managed values on disconnect. Session-end only observes the session; it never disconnects the application.

The package does not bundle Aider, execute coding tasks, launch a CLI or provide tools/hooks. Unknown model limits, token usage and quota are not fabricated. Real upstream and native-application acceptance remain NOT_RUN. See source.json for locked provenance and exact gaps.
