# Open Design protocol provenance

This OFM implementation references the public protocol and model facts in
`@magpie-community/opencode-opendesign-auth@0.1.14`, published under MIT by
the Magpie community (https://github.com/magpie-community/plugins/tree/main/packages/opendesign).
The npm archive's SHA-512 integrity and SHA-1 shasum were verified against
the task's locked source metadata before review.

Both published entrypoints were reviewed. `opencode.mjs` re-exports the
provider from `index.mjs`; `opencode2.mjs` is a general OpenCode 2 compatibility
bridge that imports the first entrypoint. The actual Open Design protocol is
implemented by upstream `index.mjs`, with model facts in `models.mjs` and
allowance multipliers in `rates.mjs`.

OFM's protocol, streaming parser, authentication adapter and endpoint policies
are independent implementations. This package does not import, execute,
bundle or depend on the upstream runtime or compatibility bridge. Only
host-owned network and private credential ports perform external operations.
No desktop app configuration, browser profile or locally saved key is read.

Open Design and model names identify their respective services and owners.
Review and fixture success do not establish vendor authorization, live model
entitlement, capacity or production availability. Real upstream acceptance
is NOT_RUN; source.json lists the precise gaps.
