# Source notice

Reference: `@magpie-community/middleware-required-array@0.1.0`, MIT, from
`magpie-community/plugins`, revision `d065859462647722214164d5112279815d70d0c5`,
`packages/required-array`. The package metadata explicitly declares MIT; there
is no package-local upstream LICENSE in the reviewed four-file source tree.

This OFM package is an independent implementation. It does not import, bundle
or execute the upstream runtime or its test runner. The OFM implementation is
licensed under the accompanying MIT LICENSE (OFM Extensions contributors).

Only the messages hook is contributed. It fills absent required arrays on
explicit object schemas with properties, traversing properties, $defs, items
and union branches through depth 12. It preserves existing values, built-ins,
Gemini declarations and unrelated request fields. Unsafe or oversized JSON is
rejected atomically; this is intentionally stricter than upstream fail-open.

No HTTP endpoints, credentials, provider models, response stream parsing or
quota retrieval are implemented or claimed. Unknown usage stays unknown/null.
Provider error/finish/EOF semantics belong to the provider; this hook rejects
response events rather than synthesizing success. No live upstream validation,
production factory registration, locked-bundle update or publication was run.

The provided GitHub downloader was attempted and returned HTTP 403 rate limits
before downloading files. Review therefore used the already present source
archive/extraction at the same pinned revision, comparing its four files with
a second cached extraction and the local archive. Exact files, byte counts,
local hashes and retrieval limitations are recorded in source.json. These are
not npm integrity claims and not a successful fresh GitHub download.
