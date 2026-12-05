# Warp source notice

Pure protobuf, Struct, transcript and event folding logic in wire.mjs is adapted from @magpie-community/opencode-warp-auth@0.1.0, magpie-community/plugins commit d065859462647722214164d5112279815d70d0c5, packages/warp/index.mjs. Copyright (c) 2026 magpie-community contributors, MIT; LICENSE is reproduced.

OFM independently implements native authentication and authority integration, live models/allowance, request preparation, HTTP2 profile/signer and ExecuteEvent streaming. The retained codec uses OFM's MCP server name and stricter base64 validation. Source-native filesystem/keychain/DPAPI/Secret Service readers, subprocesses, direct fetch/HTTP2 networking and Magpie/OpenCode runtime are not included. Desktop import uses only the explicitly selected, decoded private import port; there is no personal-home discovery.
