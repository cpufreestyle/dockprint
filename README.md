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

GitHub Actions runs four jobs on Ubuntu 24.04 for pull requests targeting `main`
and pushes to `main`. The `check` job lints the repository Markdown, the
`contracts` job runs the registry suite, the `web` job runs the browser
fingerprinting suite and builds the deployable app, and the `protocol` job
runs the protocol proposal checks with the pinned review tools.

## Web app

`web/app/` holds the deployable app. It computes a real SHA-256 fingerprint of a
selected file in a browser worker and keeps the file bytes on the device.

```sh
npm ci --prefix web --ignore-scripts --no-audit --no-fund
npm run build:app
```

The build writes `web/app/dist/`, a static directory that a static host can
serve. See [the app notes](web/app/README.md) for the deployment rules.

## Project decisions

- [ADR 0001 — Repository and provenance architecture][architecture]
- [ADR 0002 — Registry protocol v1 proposal](docs/adr/0002-registry-protocol-v1.md)
- [ADR 0003 — Deployable web app and same-origin rules](docs/adr/0003-deployable-web-app.md)
- [ADR 0004 — Record identity and verification links](docs/adr/0004-record-identity.md)
- [ADR 0005 — Same-origin read-only RPC relay](docs/adr/0005-rpc-relay.md)
- [Privacy constraints](docs/privacy.md)

[architecture]: docs/adr/0001-provenance-architecture.md
