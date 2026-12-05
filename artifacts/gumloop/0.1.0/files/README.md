# Gumloop

This OFM-native package prepares chat requests for Gumloop's OpenAI-compatible
endpoint and provides a trusted host adapter for API-key authentication and
per-account model discovery.

The source baseline is `@magpie-community/opencode-gumloop-auth@0.1.2` from
`magpie-community/plugins@d065859462647722214164d5112279815d70d0c5`. The
upstream package archive and directory tree are pinned in `source-review.json`.
The npm package lookup returned 404, so this record deliberately contains no
npm integrity or tarball claim. No direct or transitive runtime dependencies
were declared in the pinned package source.

## Authentication and requests

Authentication requires both the Gumloop API key and the User ID shown in the
Gumloop connector settings. The trusted host validates them against the
account-specific model endpoint before committing them to OFM's credential
vault. Chat requests use `Authorization: Bearer <apiKey>` and
`x-auth-key: <userId>`; package code never reads either secret or creates those
headers itself.

Model discovery reads Gumloop's live `/models` response for the selected
account and includes only active, unrestricted, tool-capable chat models. The
package does not claim a static list of entitlements. Model context and image
capabilities remain unknown when Gumloop omits them. A route that the pinned
source specifically marked unavailable is filtered from the result.

Requests are restricted to the pinned chat endpoint. The package preserves
OpenAI-compatible tool fields, translates `max_completion_tokens` and
`reasoning_effort` as the pinned integration does, and asks streamed responses
to include usage. For the model families identified by the pinned source, it
adds a default system instruction only when no nonempty system/developer
instruction exists.

## Usage and migration

Gumloop's pinned API does not document an account balance endpoint. This
package therefore returns an explicit unknown usage snapshot instead of a
fabricated zero. The upstream package estimates credits locally from token
usage and price data; OFM's current host does not yet expose a verified
completion-accounting port for that estimate, so it is not claimed here.

There is no prior OFM Gumloop account schema to migrate. Credentials held by
other products are not imported automatically. Check-in actions are not
declared by the pinned source.

## Current limits

This is a package candidate with fixture coverage. The trusted auth/bootstrap
adapter must be connected by the production host, and real login, model
listing, chat/tool use, usage behavior, same-artifact distribution, and clean
platform installs remain `NOT_RUN`. The package's `private-provider-services`
requirement is intentionally fail-closed until that host service is present.
