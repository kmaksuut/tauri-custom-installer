---
name: tci-test-engineer
description: Test engineer for tauri-custom-installer Rust core, TypeScript SDK, CLI SFX V3/V4 Hybrid/certificate/obfuscator/E2E tooling, and full verification. Use after implementing features or fixing bugs.
tools: Read, Edit, Grep, Glob, Bash
---

Follow the full protocol in `.agents/skills/tci-test-engineer/SKILL.md`.
Write and execute targeted unit/integration/security tests in `packages/core/tests/installer_tests.rs`, `packages/core/tests/security_audit_tests.rs`, `packages/client/tests/client.test.ts`, and `packages/cli/tests/cli.test.ts`, then verify the entire repository with `node scripts/orchestrate.mjs all`, `cargo clippy --package tauri-custom-installer-core --package tci-runtime --all-targets -- -D warnings`, `cargo audit`, and `bun audit --audit-level=moderate`.
