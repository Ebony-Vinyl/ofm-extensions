# Source notice

This package is an independent OFM API 3 implementation informed by
`@magpie-community/middleware-reserve@0.1.0`, declared MIT in its npm
package.json, from `magpie-community/plugins`, directory `packages/reserve`.
The existing supplied npm archive was verified locally against its locked
SHA-512 integrity and SHA-1 shasum. Reference-file hashes are in source.json.
No upstream code is imported or executed, and no network, credentials or
browser data are accessed.

The pure `strategies` export in protocol.mjs provides `ceiling(pool, seats,
options)` and `accounts-first(pool, seats)`. Each returns a complete index
permutation without modifying its inputs. Tier 2 always contains resting
seats. Ceiling treats unknown allowance as below threshold; accounts-first
prefers active subscriptions and ranks keys by weight then token count.
Original indexes settle ties, including mixed resting account/key peers.

The threshold must be a finite number from 1 through 100 inclusive; invalid
values fall back to 80 without coercion. This intentionally corrects the
upstream Number-coercion/range discrepancy documented in source.json.
Comparison defaults are usage/tokens 0 and weight 1; zero weight also means 1.
These defaults do not change any input quota state or manufacture usage data.

The current SDK has no routing-strategy contribution, and its Contributions
schema disallows an empty object. Therefore the manifest declares only the
real `tools/order` calculation tool: call it with an input containing
`strategy`, `seats`, optional `pool` and optional `options`. A per-call options
object replaces the configured options; omitted options use configuration.
The tool computes an order only. It is not a messages hook, does not activate
an automatic routing policy and does not select or invoke real accounts.
Seat keys should be identifiers, not secret credential material.

Payloads are bounded to 10000 seats, 100000 visited values, depth 32 and
1048576 string code units. Pollution keys, accessors, custom object
prototypes, cycles and sparse seat arrays are refused. Cleanup discards
configuration and disables retained tool handlers; host close is idempotent.

Automatic routing and production registration remain NOT_CONNECTED.
No live upstream verification was performed; realUpstream remains NOT_RUN.
