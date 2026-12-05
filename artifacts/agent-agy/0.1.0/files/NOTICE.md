# Source notice

Reference: `@magpie-community/agent-agy@0.2.0`, declared license
`MIT` in its local package.json. Source repository
`magpie-community/plugins`, commit `d065859462647722214164d5112279815d70d0c5`,
directory `packages/agent-agy`. Reviewed exclusively from the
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

Preserves the upstream magpie/ namespace for application interoperability, carries personal custom models from a host-projected read-only base, and never changes settings.json.

AGY needs the Gemini gateway at its origin, private GEMINI_API_KEY binding, GOOGLE_GEMINI_BASE_URL, --settings and --model. The host must provide a reviewed launcher/wrapper; no shell profile is written and no CLI is launched here. remote-control bypasses the gateway. Native WSL integration is NOT_READY.

Upstream direct-model lookup uses inherited membership; OFM uses own-key checks and rejects prototype pollution. A selected route absent from the supplied catalog is included explicitly.

These are configuration-ingress plans and native receipt messages, not an upstream
model execution protocol. Production wiring remains NOT_CONNECTED, native writes
NOT_READY and real upstream/application acceptance NOT_RUN. See source.json.
