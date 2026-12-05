# Source notice

Reference: `@magpie-community/agent-pi-desktop@0.2.0`, declared license
`MIT` in its local package.json. Source repository
`magpie-community/plugins`, commit `d065859462647722214164d5112279815d70d0c5`,
directory `packages/pi-desktop`. Reviewed exclusively from the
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

Preserves pi-desktop-app agent ID, local.magpie-gateway manifest identity and stable magpie/magpie-N provider IDs for compatibility. The generated application manifest is data with main=manifest.json and provider.register only; it is not another OFM provider contribution.

Known reasoning levels map none to off and omit ultra. Default is high or nearest supported above, then below; output is capped at known context. Unknown limits are omitted. Provider cards contain at most 64 models and keep consecutive vendor groups together when possible.

Upstream declaredModels uses a normal object as a seen set, accidentally dropping toString and other inherited names; OFM uses Set. Unsupported preferred thinking levels fall back to high rather than indexing from -1.

Native port may write only the owned manifest; Pi-Desktop database and saved keys remain app-owned. User must load the local folder, enter a host-assigned key for each provider card and choose a model per chat. No hard-coded permissive public gateway key is assumed.

Pi-Desktop >=0.22.0 reads provider declarations on startup or disable/enable, not code-only reload. Disconnect cannot remove cached cards; the user must remove the local plugin in Pi-Desktop. No doctor script reads any database or local credentials.

These are configuration-ingress plans and native receipt messages, not an upstream
model execution protocol. Production wiring remains NOT_CONNECTED, native writes
NOT_READY and real upstream/application acceptance NOT_RUN. See source.json.
