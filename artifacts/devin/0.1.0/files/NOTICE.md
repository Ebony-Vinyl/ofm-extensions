# OFM Devin provider source notice

Protocol reference: `@magpie-community/opencode-devin-auth@0.1.46`, MIT,
from `magpie-community/plugins`, package directory `packages/devin`, revision
`a032865fec0d032f86c56691335798c7293c14a4`.

OFM independently implements its provider contract, PKCE sign-in, private
RPC requests, protobuf framing, streaming response translation, model catalog
and usage normalization. It does not import, execute or depend on the
upstream runtime. `models.mjs` records factual model IDs, labels and limits
from the integrity-verified upstream snapshot (59 families, 300 variants).
The source npm archive declares MIT but contains no separate license text or
copyright-holder statement; no upstream copyright attribution is invented.

Devin and Windsurf are third-party services and trademarks. No affiliation or
service availability is claimed. Real upstream acceptance is NOT_RUN.
No user credential files, browser profiles, CLI installations, environment
server overrides, background keep-alive requests or Magpie account databases
are used. Secrets enter only through the host-private auth/vault ports;
chat Authorization uses the declared Basic credential binding, and the
reviewed RPC metadata contains credentials only inside private requests.

The package deliberately exposes text chat and function tools only. The
unsupported and unverified compatibility features are enumerated in
`source.json`; a reviewed model snapshot is not proof of account entitlement.
