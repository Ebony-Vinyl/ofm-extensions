# Source notice

This OFM API3 provider is an independent implementation based on static protocol review of `magpie-plugin-codar` version `0.3.4` (MIT), published from MisonL/magpie-plugin-codar, commit `2651dbcb4ce50ada3411e59a136f01fb1a267cf3`.

Reviewed material: index.mjs, lib/internal.mjs, lib/catalog.mjs, and package metadata. Endpoint and model catalog facts are recorded in source.json. No upstream runtime is imported, bundled or executed. No Codar desktop configuration, browser data or local credentials are read. The upstream Go proxy, desktop User-Agent impersonation and automatic campaign claims are not included. OFM identifies itself explicitly and preserves client_not_supported as a refusal, not a successful sign-in.

The upstream MIT license grants permission to use, copy, modify and distribute its software subject to retaining its copyright and permission notice for copied portions. This package contains independently authored implementation code and transcribed protocol/model facts, rather than upstream implementation code. Live upstream acceptance is NOT_RUN.
