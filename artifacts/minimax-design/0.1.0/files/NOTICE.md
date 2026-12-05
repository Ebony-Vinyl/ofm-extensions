# MiniMax Design source notice

source-core.mjs, decrypt.mjs and media.mjs adapt pure code/assets from @magpie-community/opencode-minimax-design-auth@0.2.0, magpie-community/plugins commit d065859462647722214164d5112279815d70d0c5, packages/minimax-design-auth. Copyright (c) 2026 contributors, MIT license reproduced in LICENSE. This is the provider package, not @magpie-community/agent-minimax-design and not the MiniMax Code provider.

Retained source includes AES-GCM v2enc decryption, model aliases and backend parameters, pure catalog/wallet parsing, reference upload shaping and native image/video payload/status builders. Image submission is separated from polling for OFM durable operations. URL checks also reject credentials, ports, queries and fragments in account gateway bases.

OFM independently supplies API3 authorization, explicit import selection, private credential authority, protocol projection, native host transport/operations, durable submission records, approved asset downloads and cancellation. The package has no personal-home search, filesystem/keychain access, subprocess, direct network fetch, Magpie business call or sibling package runtime import. wire-input.mjs is an OFM-owned package-local projection reused as source code; it has no sibling runtime dependency.
