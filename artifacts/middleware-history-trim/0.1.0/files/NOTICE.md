# Source notice

This is an independent OFM API3 implementation informed by
`@magpie-community/middleware-history-trim@0.1.2`, declared MIT in its
package.json, from `magpie-community/plugins` commit
`d065859462647722214164d5112279815d70d0c5`, directory
`packages/history-trim`. The fetched directory contains an upstream LICENSE
file; its bytes and verified Git blob hash are recorded in source.json. All
seven fetched files are listed there with their SHA-256 digests.

No upstream runtime, Magpie code, local credentials or browser data are
imported. OFM owns the hook adapter, payload validation and the immutable
message transformation. There is no provider transport, model probe,
authentication or quota service.

The hook trims only the historical part of a conversation: everything before
the last assistant message is eligible. Tool results may be shortened to a
configurable character budget, tool-result payloads may be compressed, and
duplicate adjacent messages may be dropped. The live turn, tool messages
themselves, and system prompts (unless explicitly opted in) are preserved.
Thinking blocks are never treated as answers.

Payload validation rejects prototype-pollution keys and transport-injection
keys such as `url`, `headers`, `apiKey` and `authorization`, bounds node count
to 100000, depth to 64 and serialized size to 4 MiB.

No live upstream verification was performed; real behavior remains NOT_RUN.
