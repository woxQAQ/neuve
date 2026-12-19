# 0010: Release and distribution

Status: accepted, 16 October 2026. Source: decisions [6.5](../../process/decisions.md).

## Context

`bun run test` rebuilt and re-signed the CLI binary that `~/.local/bin/neuve` symlinks to. Every test run replaced the command that other sessions were using. Local launch scripts had also drifted from the code.

## Decision

- The [release workflow](../../.github/workflows/release.yml) builds one native archive per target from the same commit and pinned Graph source. Apple silicon, Linux x64 and Linux arm64 must all be present before checksumming. The installer verifies the selected archive before replacement.
- Neuve includes the CLI, Graph, the skill, the review desk and the semantic workers. Model snapshots are separate. The installer can register the [background worker schedule](0002-event-driven-processes.md) for the current user.
- Development and tests run from source. They never build into, or overwrite, the installed binary.
- End-to-end tests exercise the release build, because the final distribution is what users get.
