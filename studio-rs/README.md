# Studio Rust engine

The default Studio editor loads the bundled WASM; legacy DOM rendering remains available through `/?renderer=dom` (and the managed-renderer route). A normal package install requires no Rust compiler. The optional native Rust headless executable is not shipped as a platform binary; Chrome fallback remains available.

To build from the included source and lockfile, install Rust 1.96.0 and the wasm32 target:

```sh
rustup toolchain install 1.96.0 --profile minimal --target wasm32-unknown-unknown
npm run build:studio-rust
cargo +1.96.0 test --manifest-path studio-rs/Cargo.toml --workspace --locked
```

For the browser module only, run `node scripts/build-rust-canvas.mjs --wasm-only`. Add `--no-copy` to compile locked sources and compare their WASM export signatures against the bundled artifact without overwriting it. Build flags remap machine-specific source paths from the public browser artifact. Cross-platform binary bytes may differ; the checked-in browser artifact must be tested directly. The native headless build needs the host's Rust/linker and system font configuration. Windows builds use the .exe filename; binaries are intentionally excluded from release paths.

Original workspace code is governed by the repository root LICENSE (MITNC-1.0); do not publish these crates independently. Third-party components retain their original terms: see THIRD_PARTY_NOTICES.md and the Rust standard-library notice bundle.
