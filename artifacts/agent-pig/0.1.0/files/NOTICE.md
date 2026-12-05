# PiG source notice

Reference: @magpie-community/agent-pig@0.1.2 in magpie-community/plugins, commit d065859462647722214164d5112279815d70d0c5, packages/pig. Upstream package license: MIT.

This OFM implementation is independently written. It does not import, execute, bundle or depend on the upstream runtime, parsers, icon, CLI or daemon. OFM code is MIT, copyright 2026 OFM Extensions contributors. Product names identify compatibility and do not imply endorsement.

The prescribed GitHub fetch tool returned 403 rate limits. Review used the existing pinned source archive and two matching extractions. Archive SHA-256 and every package file were checked; Git blob SHA-1 and SHA-256 values are in source.json. No npm integrity/shasum lock applies to these monorepo packages.

- Configuration planning and validated receipt adaptation only; no chat engine, tool execution or native application runtime is claimed.
- Production authorize/configuration.execute ports are not connected. They must own secure target resolution, account-isolated ownership, credentials, global locks, conflict checks, journaled atomic writes, idempotency, recovery and original-value restoration. Worker onEvent never writes local files.
- Session-end and host close do not disconnect or restore. Explicit authorized restore is required. No real application or upstream credential validation was run.
- Trusted host models are projected into the openai-responses catalog. If no catalog is supplied, only the selected model is planned with unknown capability limits omitted; no built-in or live model list is claimed.
- PiG execution, Responses transport, auth.json, thinking preferences, enabledModels scope and resumed-session state are not implemented or modified.
- Default ~/.pig/agent targets only; custom environment directories and Pi sharing mode require separately reviewed host support.
- OFM uses providers.ofm and defaultProvider=ofm. Unowned collisions and user edits must be refused rather than taking over another integration.

## Required native port contract

ofm-pig-configuration/1 receives a secret-free request and private credentialBindings. A trusted authorize port must allow the exact package/action/account. The configuration port must resolve only the fixed target hints, reject unowned collisions and concurrent managed edits, preserve unrelated settings, maintain an account-private before/after journal and perform recoverable atomic transactions across every target. Bind gatewayKey privately at the declared credential name; never expose keys, original config or parser diagnostics in receipts. A read-only status or explicit restore uses no gateway credential. Cancellation before commit prevents writes; after commit retain recovery records. An account must not restore another account ownership. A result is only {action,state,revision,changed}; errors are stable safe codes.

Production native-port integration and real upstream/application acceptance: NOT_RUN / NOT_CONNECTED. Fixture receipts are not proof of native application availability.
