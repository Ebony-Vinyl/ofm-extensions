# Source notice

Reference: `@magpie-community/agent-bub@0.1.0`, declared license
`MIT` in its local package.json. Source repository
`magpie-community/plugins`, commit `d065859462647722214164d5112279815d70d0c5`,
directory `packages/bub`. Reviewed exclusively from the
provided local sparse checkout. No network or GitHub API was used. npm tarball
integrity and shasum are not applicable to this source retrieval and are not invented.

This is an independent MIT-licensed OFM implementation, not a translation or
runtime import of the upstream program. No upstream source, application binary,
icon, parser bundle or launcher is shipped. Product names and compatibility
namespace values identify interoperated applications; no affiliation is implied.

The agent does not perform native writes itself. `onEvent` reports `applied: false`
and returns a plan; an authorized host must supply the native configuration port.
The port owns fixed-path discovery, version/platform checks, symlink/ACL protection,
private key binding, per-account durable journal, atomic revisions, idempotency,
conflict detection and restoration. No user credentials or browser data were read.
Session end observes only and never disconnects automatically.

Application semantics and known limitations:

Requires Bub >=0.5.1 named-provider support; older releases fail on a magpie: model. The host must check the installed version, not assume the directory proves compatibility.

Preserves magpie: model selection, OpenAI api_base /v1 mapping, whole providers.magpie replacement and per-leaf ownership markers. Native port must bind the key consistently into both the provider and its leaf marker, preserve YAML comments/fallback_models/other providers and restore the whole original provider. Restart bub gateway and chat sessions.

These are configuration-ingress plans and native receipt messages, not an upstream
model execution protocol. Production wiring remains NOT_CONNECTED, native writes
NOT_READY and real upstream/application acceptance NOT_RUN. See source.json.
