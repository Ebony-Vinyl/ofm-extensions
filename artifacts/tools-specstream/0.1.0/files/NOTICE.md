# Source notice

Independent OFM implementation informed by @magpie-community/tools-specstream@0.1.0, license MIT, from magpie-community/plugins commit d065859462647722214164d5112279815d70d0c5, packages/specstream. No upstream executable source is bundled or imported. Source metadata was supplied locally; no network access or new archive integrity verification occurred.

Host contract: request(request, options) returns {status, text, redirected?}. Host enforces granted origins, zero redirects, bounded response bytes, cancellation and no automatic retry. configuration.apiKey is host-owned; no ambient key reads. Search and extraction are read-only but can consume credits; idempotent is not a promise of no billing.

Real upstream acceptance remains NOT_RUN and production wiring NOT_CONNECTED. Local contract and VM results do not establish live availability.
