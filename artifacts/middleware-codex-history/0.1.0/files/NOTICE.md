# Source notice

This independent OFM API3 implementation references
`@magpie-community/middleware-codex-history@0.1.2` (MIT), retrieved from
`magpie-community/plugins` commit
`d065859462647722214164d5112279815d70d0c5`, directory `packages/codex-history`.
The upstream LICENSE credits Copyright (c) 2026 Codex Filter Manager
contributors. Its PROVENANCE.json attributes
`unisong/magpie-codex-history-filter` commit
`43e0b5c8d5e1542a4bb58054f1c3c7f6ee0e7120` and Codex Filter Manager v1.0.5,
commit `40f98308f364ca8533c30c11a2cede4ea00542f3`, MIT. This attribution is
retained; historical repositories were not fetched or independently verified.
All ten actual fetched files, recomputed Git blob hashes, SHA-256 values and
upstream provenance metadata are recorded in source.json.

No upstream runtime or Magpie module is imported. No local Codex history,
credential files, browser data, proxy services or model probes are accessed.
The host supplies complete plaintext Responses request bodies and trusted
protocol/phase metadata. Filtering defaults to off; aliases only choose rules.
The `magpie:` configuration key prefix is an upstream-compatible rule namespace,
not a dependency on Magpie. Native hooks use messages events only.

`prepareRequest` is a pure body transform, not a network request plan.
`responseEvents` validates host-native event sequences; it does not parse
vendor transport bytes or create responses. Unknown usage remains unknown.

The filter preserves tool call_id pairs and nested ordinary resource IDs.
Historical web searches become labeled assistant data; no results are invented.
References requiring server-side context, ciphertext or compaction are rejected
rather than silently discarded. OFM intentionally fails closed for selected
group/provider attempts too; upstream Magpie instead lets those attempts pass
unchanged because its provider hook cannot refuse. No live provider was tested.
Production registration and trusted Responses/final-provider hook wiring are
outstanding integration work, not claimed as delivered by this package.
