# Source notice

This is an independent OFM API3 implementation informed by
`@magpie-community/middleware-antigravity-cloak@0.1.9`, declared MIT in its
package.json, from `magpie-community/plugins` commit
`d065859462647722214164d5112279815d70d0c5`, directory
`packages/antigravity-cloak`. The upstream README also credits
`hexiaolv/magpie-antigravity-cloak` (MIT). The fetched directory contains no
standalone upstream LICENSE; no missing copyright text has been invented.
All five fetched files and their verified Git blob hashes are in source.json.

No upstream runtime, Magpie code, local credentials or browser data are imported.
OFM owns the hook adapters, input validation and immutable transformations.
There is no provider transport, model probe, authentication or quota service.
`prepareRequest` is a pure request-body transform, not an HTTP request plan.
`responseEvents` validates supplied native events and performs no decoding or
network activity. Missing usage is explicitly unknown, not zero.

Rewriting provider-bound identity phrases can conflict with account terms and
can lead to account restrictions. Compatibility is not guaranteed. No live
Antigravity verification was performed. The trusted host must supply final
provider metadata at a provider-phase messages hook. Missing metadata is a
no-op; this package does not guess the provider from user-controlled JSON.
