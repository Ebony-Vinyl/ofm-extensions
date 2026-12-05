# Source notice

This is an independent OFM API3 implementation informed by
`@hoptoper/magpie-agent-wispterm@0.1.0`, declared MIT in its package.json. The
npm tarball URL, integrity and shasum are recorded in source.json exactly as
retrieved; no digest was re-computed in the pass that wrote this notice, so the
record is provenance, not a fresh verification claim.

WispTerm terminal agent configuration planning.

No upstream runtime, Magpie code, local credentials or browser data are
imported. OFM owns the agent adapter, input validation and the configuration
plan it returns. There is no provider transport, model probe, authentication or
quota service in this package.

The agent only plans configuration writes (`baseURL`, `apiKey` binding,
`model`, `modelInfo`). It never performs the write itself: the trusted host must
supply the native configuration port. `onEvent` reports `applied: false` because
nothing is applied inside the worker.

No live upstream verification was performed; real behavior remains NOT_RUN and
production wiring remains NOT_CONNECTED.
