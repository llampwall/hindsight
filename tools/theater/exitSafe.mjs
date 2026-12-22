// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// exitSafe.mjs — imported FIRST by a tool that fetches and may call process.exit.
//
// On Node 24 for Windows such a tool can abort on its way out, with exit 3221226505 and "Assertion
// failed: !(handle->flags & UV_HANDLE_CLOSING)" in place of its own code. Node's fetch parses HTTP
// with WebAssembly. From the third answer on, V8 compiles the parser's busy functions again,
// optimized, on a background thread, and a process.exit during that compile ends in the assertion.
// Measured on 24.14.1: every run with three or more fetches aborted, closing the connections first
// changed nothing, and none aborted without the second compile. A tool's few answers never need it.
import { setFlagsFromString } from 'node:v8'

setFlagsFromString('--no-wasm-dynamic-tiering')
