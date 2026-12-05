# Source notice

Reference: `@magpie-community/middleware-privacy-gate@0.4.1`, MIT, from
`magpie-community/plugins`, revision `d065859462647722214164d5112279815d70d0c5`,
`packages/privacy-gate`. Upstream LICENSE identifies its contributors as
ShyPie contributors. No upstream assets, page UI or runtime are distributed here.

This is an independent OFM implementation, not an upstream import. The OFM
implementation uses the accompanying MIT LICENSE (OFM Extensions contributors).

The messages hook checks structural attachments, encoded blobs and model globs.
It defaults to fail-closed; guide mode replaces protocol content parts with a
fixed text-only local-extraction prompt and optionally configured tool names.
Attachment data, URLs, filenames and freeform metadata are not included in the
prompt. Guide mode never executes an extractor. This package does not mask
plaintext PII/secrets; separate host text masking remains necessary.

Inspection and JSON size are bounded. Unlike upstream sampled scanning, text
budget overflow rejects, rather than allowing uninspected text. Vendor replay
exemptions are restricted to the implemented Anthropic, Responses and Gemini
positions. Chat-specific nonstandard replay signatures are not exempted. No
page, usage logging, per-agent UI, file access or network is contributed.

Local binary bypass requires trusted hostDerived context and BOTH matching
resolved provider/model lists. Payload-local/provider/agent claims never grant
that bypass. The current messages event is not a final-provider hook; absent
trusted final-route evidence, binary content is rejected/withheld. This is not
a guarantee against later routing or content changes by other enhancements.
Trusted egress-phase product wiring is still required for that guarantee.
Explicit disabledAgents/protectUnknownAgent opt-outs remove protection and
must be configured deliberately.

No provider endpoints, credentials, models, stream parser or quota retrieval
are claimed. Unknown usage remains unknown/null. Response errors, finish and
EOF belong to provider implementations; response events are rejected here.
Real upstream acceptance, production registration and publication are NOT_RUN.

The supplied downloader obtained 23 of the 24 source files before GitHub HTTP
403 rate limiting. The missing privacy-gate.test.mjs and complete metadata were
reviewed from existing same-revision archive/extractions; cached files were
compared against the local archive and a second extraction, and the 23 freshly
downloaded files were compared byte-for-byte. source.json records every actual
file, origin and hash. No npm tarball integrity match or complete fresh download
is claimed.
