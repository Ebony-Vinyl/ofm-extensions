# Source notice

This is an independent OFM API3 implementation informed by
`@magpie-community/middleware-empty-reply@0.1.0`, declared MIT in its
package.json, from `magpie-community/plugins` commit
`d065859462647722214164d5112279815d70d0c5`, directory
`packages/empty-reply`. The fetched directory contains no standalone upstream
LICENSE; no missing copyright text has been invented. All four fetched files
and their verified Git blob hashes are in source.json.

No upstream runtime, Magpie code, local credentials or browser data are
imported. OFM owns the hook adapter, input validation and immutable
transformations. There is no provider transport, model probe, authentication
or quota service.

The hook only rewrites a completion that carries no answer at all: a whole
Anthropic `message` with `stop_reason: "end_turn"` and no answer block, a
whole Responses reply with `status: "completed"` and no output answer, or a
stream that reaches its terminal marker without any answer. Thinking, reasoning
and signature blocks are not answers. Token-limit, refusal and tool-call
completions are left untouched, because those are real terminal outcomes rather
than empty turns.

Stream state is kept per session/turn/account key, bounded to 256 concurrent
streams, and released on the cleanup phase. A native `ExecuteEvent` identity
cannot be rewritten or dropped by a hook, so an empty native `finish` is
rejected through the host `reject` port instead of being converted into a
fabricated success or a fake token-limit reason.

No live upstream verification was performed; real behavior remains NOT_RUN.
