# Source notice

Independent OFM API3 implementation informed by static review of `magpie-deepaicode` version `0.2.7`, MIT, from aqiu817/magpie-deepaicode commit `68b7be2ba7ec347692f256925ccd3d8af1685f62`. Upstream protocol documentation credits the MIT-licensed DeepAICode2API project for original protocol research. No code from either upstream runtime is imported, bundled or executed.

Reviewed material includes PROTOCOL.md and src/constants.mjs, direct.mjs, catalog.mjs, fetch.mjs, machine.mjs, usage.mjs, util.mjs. Protocol facts and the newer 2026-11-23 catalog snapshot are recorded in source.json. OFM's SHA-256 implementation follows FIPS 180-4 and is tested against public known-answer vectors, not against itself.

This package never reads desktop credential files, browser profiles, device registries or the filesystem. The trusted host must explicitly supply the actual device identity and a random instance identifier; OFM uses one device fingerprint across accounts and does not derive identities from credentials or rotate fingerprints to obtain quota. The upstream MIT permission and warranty terms apply to upstream material; this independently authored implementation is distributed under the enclosed OFM MIT LICENSE. Real upstream acceptance is NOT_RUN.
