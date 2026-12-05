# Reasonix Desktop 1.x source notice

Reference: @magpie-community/agent-reasonix-desktop@0.1.1 in magpie-community/plugins, commit d065859462647722214164d5112279815d70d0c5, packages/reasonix-desktop. Upstream package license: MIT AND BSD-2-Clause AND BSD-3-Clause.

The upstream MIT bridge attributes SivanCola (2026). Upstream vendor.mjs includes smol-toml 1.9.1 (BSD-3-Clause) and dotenv 18.0.9 (BSD-2-Clause); its icon attributes Reasonix Contributors. None are redistributed here.

This OFM implementation is independently written. It does not import, execute, bundle or depend on the upstream runtime, parsers, icon, CLI or daemon. OFM code is MIT, copyright 2026 OFM Extensions contributors. Product names identify compatibility and do not imply endorsement.

The prescribed GitHub fetch tool returned 403 rate limits. Review used the existing pinned source archive and two matching extractions. Archive SHA-256 and every package file were checked; Git blob SHA-1 and SHA-256 values are in source.json. No npm integrity/shasum lock applies to these monorepo packages.

- Configuration planning and validated receipt adaptation only; no chat engine, tool execution or native application runtime is claimed.
- Production authorize/configuration.execute ports are not connected. They must own secure target resolution, account-isolated ownership, credentials, global locks, conflict checks, journaled atomic writes, idempotency, recovery and original-value restoration. Worker onEvent never writes local files.
- Session-end and host close do not disconnect or restore. Explicit authorized restore is required. No real application or upstream credential validation was run.
- The upstream package license is MIT AND BSD-2-Clause AND BSD-3-Clause, not MIT alone. The bridge is MIT; BSD-licensed vendored TOML/dotenv parsers and the embedded icon are not copied or imported.
- Reasonix 1.x configuration only, not Studio 2.x. TOML provider-array edits, dotenv private key writes and durable multi-file recovery require the native port; no parser or writer is bundled.
- Only default ~/.reasonix target hints are planned. Windows APPDATA, custom REASONIX_HOME resolution and real application behavior remain unverified.
- OFM reserves ofm-agent and OFM_REASONIX_DESKTOP_API_KEY rather than the upstream Magpie names. Known output is conservatively clamped to known context; unknown limits remain absent.

## Required native port contract

ofm-reasonix-desktop-configuration/1 receives a secret-free request and private credentialBindings. A trusted authorize port must allow the exact package/action/account. The configuration port must resolve only the fixed target hints, reject unowned collisions and concurrent managed edits, preserve unrelated settings, maintain an account-private before/after journal and perform recoverable atomic transactions across every target. Bind gatewayKey privately at the declared credential name; never expose keys, original config or parser diagnostics in receipts. A read-only status or explicit restore uses no gateway credential. Cancellation before commit prevents writes; after commit retain recovery records. An account must not restore another account ownership. A result is only {action,state,revision,changed}; errors are stable safe codes.

Production native-port integration and real upstream/application acceptance: NOT_RUN / NOT_CONNECTED. Fixture receipts are not proof of native application availability.
