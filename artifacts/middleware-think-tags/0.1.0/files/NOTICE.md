# Source notice

This independent OFM API3 enhancement was informed by
`@magpie-community/middleware-think-tags@0.1.0` (commit `719ba0c6212999f3f15a7d3d1fc85dfdc06263a8`), declared MIT in package.json,
from `magpie-community/plugins`, directory `packages/think-tags`.
The supplied npm archive was locally rechecked against its locked SHA-512
integrity and SHA-1 shasum. Source file SHA-256 hashes are in source.json.
No standalone upstream LICENSE is included in that published archive.

No upstream runtime, Magpie implementation, credentials or browser data are
imported. The implementation uses a value-in/value-out stream reducer and an
OFM-owned, bounded lifecycle adapter. No network/provider/auth/usage surface
is exposed. All entry-graph imports are static package-relative imports.

Whole replies remove only the first leading, case-sensitive think block and
its surrounding whitespace. Only the first eligible text part per message
is touched. Text after the answer begins is never interpreted as a tag.
Chat reasoning_content takes precedence over reasoning, including an empty
reasoning_content. Whole empty reasoning is retained; streamed empty reasoning
fields are removed. A reasoning chunk after the block closed is not reopened,
matching the reference behavior. Thinking signatures are never converted.
An unterminated thinking block discards confirmed internal text and retains
only a possible closing-tag prefix, matching the reference stream semantics.

Wire streams use a host-derived response hook payload of `{ events: [...] }`.
The pure reducer returns `{ events, state }`; held text is emitted as valid
wire deltas before terminal markers. Unlike the reference, Anthropic and
Responses also flush pending delimiter prefixes, and Chat finish markers
without a delta can flush/close the block. Complete Responses snapshots are
transformed independently and are not concatenated into delta text.

The current native ExecuteEvent host binds type, sequence and requestId and
cannot expand a terminal marker into extra text events. Native strip can edit
text while retaining that identity; if text remains held at finish it fails
explicitly with THINK_TAGS_NATIVE_FLUSH_REQUIRED instead of dropping it.
Native Chat reasoning-to-text conversion similarly fails explicitly with
THINK_TAGS_NATIVE_CONVERSION_UNAVAILABLE. Full wire-stream behavior needs a
host adapter that forwards events arrays; production registration is not
connected by this package task. This is not evidence of a live product path.

State is isolated by session, request and account, then by Anthropic index,
Chat choice index or Responses item_id/content_index. Limits: 256 requests,
256 slots per request, JSON depth 64, 100000 nodes, and 4 MiB payload/pending
text. Cleanup frees a request even after cancellation; close clears all state.
Prototype keys, transport keys, accessors and non-JSON payloads are rejected.
No live upstream verification was performed; realUpstream remains NOT_RUN.
