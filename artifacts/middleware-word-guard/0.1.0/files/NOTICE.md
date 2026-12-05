# Source notice

This is an independently implemented OFM API3 enhancement informed by
`@magpie-community/middleware-word-guard@0.1.1` (MIT), from
`magpie-community/plugins`, directory `packages/word-guard`. The supplied npm
archive's SHA-512 integrity and SHA-1 shasum were locally recomputed and match
the locked values in source.json. The upstream runtime was read as reference,
not executed, copied into the package or imported. No GitHub access was used.

OFM owns the protocol-indexed text-slot selection, edit-trie immutable updates,
instance-local matcher lifetime, payload validation and host hook adapter.
Literal words are trimmed and escaped, then precede regex fragments in a
case-insensitive global alternation. JavaScript replacement-string semantics
are retained. Requests examine only user-owned text, last or all as configured;
system prompts, tool calls and tool results are not searched for matches.

Reply masking is opt-in and mask-only, below HTTP 400. Chat, Anthropic,
Responses and Gemini whole replies and documented wire events are supported,
as is OFM native ExecuteEvent answer text without changing event identity.
Words split across streamed events are deliberately not joined. Error, finish,
reasoning, tool and usage events are not manufactured or reinterpreted.

Only bounded JSON data is accepted: 4 MiB serialized UTF-8, 100000 nodes and
depth 64; matcher configuration is limited to 512 entries and 65536 characters.
Prototype-pollution keys are refused recursively; transport keys are refused
at payload/body envelope boundaries, not inside legitimate media or tool data.
Regex fragments require trusted configuration; bounds do not eliminate ReDoS.
Unknown/malformed options fail explicitly. The words and patterns text fields
accept JSON arrays because API3 has no array widget; programmatic arrays work
as well. Cleanup drops the lazy compiled matcher and retains no streamed text.

Malformed upstream text-slot handling and its missing streamed-status gate are
corrected as detailed in source.json. These intentional safety differences are
not claims of stronger cross-event filtering or live upstream acceptance.

No network, credentials, provider, authentication, model or usage service is
exposed. Production integration is NOT_CONNECTED; real upstream acceptance is
NOT_RUN. No live service or account was contacted.
