# Source and independent implementation notice

Reference: `@magpie-community/opencode-tabbit-auth@0.1.6`, declared MIT, local `packages/tabbit` at d065859462647722214164d5112279815d70d0c5. Upstream authors and contributors are acknowledged. This compatibility package is unofficial, with no vendor affiliation.

Independent OFM code. No upstream icons, parsers, browser code, bridges or executables are shipped or imported. No network/GitHub access or personal credential reads were performed. All network and private credential effects need reviewed, account-scoped host ports. Fixed-origin profiles are not evidence of production wiring.

Upstream defaults unstated limits to 131072/32768 and unknown percentage amount to zero; OFM uses null. Advertised image support is not supported by its text turn builder (index.mjs:79-89); OFM exposes text-only and refuses image inputs. Server tools are not client tools.

Rather than probing both account bases with a pasted token, OFM requires explicit cn/intl site selection and pins it in private account secrets. Desktop import is consent-gated macOS host capability, not bundled cookie decryption.

Rooms are scoped by full AccountRef, credential revision, session and model, bounded in memory. Old snapshot answers are never replayed as new text. Rejoin/invalid-room automatic recovery is not implemented; a failed room is discarded and the next request creates a fresh one. Cancellation sends best-effort independent five-second stop. No upstream parser is shipped.

Production NOT_CONNECTED; real upstream NOT_RUN. See source.json.
