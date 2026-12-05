# Source notice

Behavioral reference: `magpie-review-rules@1.1.3` (MIT), specifically engine.js,
middleware.js, host.mjs, README.md and package.json from the locked npm tarball.
The reference LICENSE identifies Copyright (c) 2026 magpie-review-rules contributors.

This is an independent OFM implementation. It does not import, bundle, install or
execute the upstream runtime. OFM code is licensed under the accompanying MIT LICENSE,
Copyright (c) 2026 OFM Extensions contributors.

Review detection and preset labels describe request transformations only; they are
not evidence of any provider's model capabilities. The upstream dynamic JavaScript
compiler is not reproduced in the OFM worker. Custom rules require an explicitly
injected, isolated host evaluator and fail clearly when that capability is missing.
No upstream management page, local model-catalog polling, package-directory writes,
network request, local credential read or background server is performed.
Real upstream and production-host product acceptance remain NOT_RUN. See source.json.
