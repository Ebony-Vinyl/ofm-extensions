// Stable acceptance entry point: keep the protocol and host fixture suites
// independently runnable while making the package's full contract suite
// discoverable by the OFM package selector.
import './protocol.test.mjs'
import './host.test.mjs'
