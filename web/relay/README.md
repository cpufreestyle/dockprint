# Dockprint read-only RPC relay

The relay serves the built web app and forwards read-only JSON-RPC calls to
the ME Network EVM endpoint. The published endpoint is plaintext HTTP, so a
page served over HTTPS cannot call it directly. The page and the relay share
one origin, and the relay never accepts a write.

The verification reader in `web/src/registry-lookup.ts` resolves the
deployment `rpcPath` against the page origin, so this service is the server
half of that path.

See [ADR 0005](../../docs/adr/0005-rpc-relay.md) for the decision and the
threat model.

## Run

From the repository root, with Node.js 22:

```sh
npm run build:app
STATIC_DIR=web/app/dist RPC_URL=http://118.175.0.249:8545 RPC_PATH=/rpc node web/relay/server.mjs
```

In Windows PowerShell, set the variables first and start the service in a
second statement:

```powershell
npm run build:app
$env:STATIC_DIR = "web/app/dist"
$env:RPC_URL = "http://118.175.0.249:8545"
$env:RPC_PATH = "/rpc"
node web/relay/server.mjs
```

The service listens on `PORT` and `HOST`, and defaults to port `8081` and
`0.0.0.0`.

| Variable | Meaning |
| --- | --- |
| `PORT` | The listening port, `8081` by default. |
| `HOST` | The listening address, `0.0.0.0` by default. |
| `RPC_URL` | The upstream JSON-RPC endpoint. |
| `RPC_PATH` | The same-origin path that answers the relay, `/rpc` by default. |
| `STATIC_DIR` | The directory with the built app. Optional. |

## Endpoints

- `POST` on the configured path forwards one JSON-RPC call or a batch of them.
  The method must be on the read-only allowlist, otherwise the request is
  refused before it reaches the upstream.
- `GET` and the other paths serve the static app from `STATIC_DIR`.

The forwarded body is unchanged. The relay keeps no request, logs no body and
has no write path.

## Checks

```sh
node --test web/relay/test/relay.test.mjs
node web/relay/probe.mjs
```

The tests run against a local stub upstream and cover the allowlist, the code
read, the configurable path, the refusal of a mixed batch, the request size
limit, the unavailable answer for a failed upstream, the static serving and
the path containment. The probe sends read-only calls to the live endpoint and
exits with `0` when every probe answers.
