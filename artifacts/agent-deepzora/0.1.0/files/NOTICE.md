# Source notice

Reference: `@magpie-community/agent-deepzora@0.2.1`, declared license
`MIT AND AGPL-3.0-only AND BSD-2-Clause AND BSD-3-Clause` in its local package.json. Source repository
`magpie-community/plugins`, commit `d065859462647722214164d5112279815d70d0c5`,
directory `packages/deepzora`. Reviewed exclusively from the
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

Upstream package.json declares MIT AND AGPL-3.0-only AND BSD-2-Clause AND BSD-3-Clause; this independent MIT implementation carries none of the upstream icon, TOML/dotenv parsers, bridge or executable code. The upstream compound declaration is preserved verbatim in provenance.

Replaces the upstream intermediate magpie-agent.json/polling bridge with an explicit native TOML + dotenv transaction plan. Provider magpie-agent and MAGPIE_DEEPZORA_API_KEY are reserved, catalog IDs are literal object keys, and credentials never enter TOML or worker data.

Native port must implement provider/credential collision refusal, duplicate/multiline dotenv rejection, per-account private durable before/after journal, CAS, lock/recovery and exact byte restoration if untouched; merge unrelated edits without overwriting managed edits. No parser, poller or process-exit handler is bundled.

Upstream control mapping writes unknown capacities as zero; OFM omits unknown fields. Custom DEEPZORA_HOME, Windows layout and conflicting standalone integration need native validation. Restart and a new conversation are required; project/CLI/existing session precedence is retained.

These are configuration-ingress plans and native receipt messages, not an upstream
model execution protocol. Production wiring remains NOT_CONNECTED, native writes
NOT_READY and real upstream/application acceptance NOT_RUN. See source.json.
