# Source and independent implementation notice

Reference: `@magpie-community/opencode-agnes-code-auth@0.3.5`, declared MIT, local `packages/agnes-code` at 545c080afdd20d38bc42181e1708f13b64064b82; the package's transcribed baseline stays d065859462647722214164d5112279815d70d0c5. Upstream authors and contributors are acknowledged. This compatibility package is unofficial, with no vendor affiliation.

Independent OFM code. No upstream icons, parsers, browser code, bridges or executables are shipped or imported. No network/GitHub access or personal credential reads were performed. All network and private credential effects need reviewed, account-scoped host ports. Fixed-origin profiles are not evidence of production wiring.

Upstream trusts any HTTPS subdomain suffix and normalizes away extra path data. OFM pins exact per-provider BFF origins for desktop import and, given several records (2.x keeps one file per account), skips expired, other-site and untrusted ones instead of letting one bad record hide a live account; no DPAPI code is shipped. Read/import requires explicit consent and a reviewed Windows session port, still NOT_READY.

Missing model limits formerly became zero. OFM keeps them null. Daily rewards have no claim endpoint: only bounded account-scoped balance observation (three reads 800ms apart, stopping when the balance moves) is retained, never an invented claim. A refused read keeps the reply words, capped at 200 characters and scrubbed of JWT/Bearer values.

Browser port must own loopback server lifetime, GET/POST callback, OPTIONS CORS and exact state binding. Exchange keeps agnes-cli first and agnes-code retry, fixed origin and x-platform. Real browser/site acceptance not run.

Production NOT_CONNECTED; real upstream NOT_RUN. See source.json.
