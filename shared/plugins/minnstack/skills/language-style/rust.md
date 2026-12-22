# Rust

## Lints

- Set `unsafe_code = "forbid"` in `[workspace.lints.rust]`. Each crate opts in with `[lints] workspace = true`.
- Run `cargo clippy --all-targets -- -D warnings`.
- Use the default `rustfmt`.

## Types

- A state is an enum with data.
- Use a newtype for each kind of ID.
- Do not add a `pub use` re-export module for convenience. Import from the defining module.

## Errors

- Each library module returns a typed error enum.
- No `unwrap` or `expect` outside tests.
