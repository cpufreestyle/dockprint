# Dockprint

Dockprint is an AIGC video provenance project for MetaEarth Hackathon 2026 HARBOR.
A browser computes a SHA-256 fingerprint from a local video. A publisher can
register the fingerprint on ME Network and later revoke the registration while
preserving its history. A verifier can fingerprint a local file and look up its
registry status. Video bytes stay on the user's device. A registration records a
wallet's assertion about a fingerprint and conveys no copyright ownership.

## Development

Use Git, Node.js 22 (`.node-version`), and npm 10 or 11. From the repository root
in an issue worktree, run the same install and Markdown checks as CI. In Windows
PowerShell, `npm.cmd` can be used in place of `npm`.

```sh
node --version
npm --version
npm ci --ignore-scripts --no-audit --no-fund
npm run check
```

GitHub Actions runs `check` on Ubuntu 24.04 for pull requests targeting `main`
and pushes to `main`. The bootstrap check covers repository Markdown. The
architecture record describes the paths and checks to add as implementation
lands.

## Project decisions

- [ADR 0001 — Repository and provenance architecture][architecture]
- [ADR 0002 — Registry protocol v1 proposal](docs/adr/0002-registry-protocol-v1.md)
- [Privacy constraints](docs/privacy.md)

[architecture]: docs/adr/0001-provenance-architecture.md
