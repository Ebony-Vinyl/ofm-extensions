# Source notice

This is an independent OFM API3 implementation informed by
`@hoptoper/magpie-agent-citebox@0.1.0`, declared MIT in its package.json. The
upstream archive was verified against the locked digest before any file was
read; npm tarball integrity/shasum do not apply to this retrieval path and are
recorded as not applicable rather than fabricated.

CiteBox citation agent configuration planning.

No upstream runtime, Magpie code, local credentials or browser data are
imported. OFM owns the agent adapter, input validation and the configuration
plan it returns. There is no provider transport, model probe, authentication or
quota service in this package.

The agent only plans configuration writes (`baseURL`, `apiKey` binding,
`model`, `modelInfo`) plus an independently stored reasoning preference that
takes effect on the next operation. It never performs the write itself: the
trusted host must supply the native configuration port. `onEvent` reports
`applied: false` because nothing is applied inside the worker.

No live upstream verification was performed; real behavior remains NOT_RUN and
production wiring remains NOT_CONNECTED.
