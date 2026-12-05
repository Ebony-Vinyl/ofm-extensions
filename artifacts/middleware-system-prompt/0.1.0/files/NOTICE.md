# Source notice

This OFM package independently implements behavior reviewed in
`@magpie-community/middleware-system-prompt@0.1.0` (MIT), from
https://github.com/magpie-community/plugins/tree/main/packages/system-prompt.
The locked npm tarball contains the middleware and README but no separate LICENSE file;
the MIT declaration is from its locked package metadata and package.json.

The upstream API-specific prompt locations, merge semantics and selector behavior
were used as a behavioral reference. No upstream runtime is imported, bundled,
installed or executed. OFM code is licensed under the accompanying MIT LICENSE,
Copyright (c) 2026 OFM Extensions contributors.

This package has no external requests, local credential reads or background process.
Real upstream and production-host product acceptance remain NOT_RUN. See source.json
for the verified tarball identity, host integration boundary and limitations.
