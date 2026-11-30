"""Run anonymous, read-only probes against officially documented ME testnet URLs."""

import hashlib
import json
from datetime import datetime, timezone
from urllib.request import Request, urlopen


EVM = "http://118.175.0.249:8545"
HUB_STATUS = "https://beta-hub-26657.explorer-testnet.me/status"
HUB_REST = "https://beta-hub-1317.explorer-testnet.me"
EXPLORER = "https://www.explorer-testnet.me/"
FAUCET = "https://www.mec.me/en-US/faucet"


def fetch_json(url, payload=None):
    request = Request(url)
    if payload is not None:
        request = Request(
            url, json.dumps(payload).encode(), {"Content-Type": "application/json"}
        )
    with urlopen(request, timeout=10) as response:
        return json.load(response)


def evm_request(method, params):
    reply = fetch_json(
        EVM, {"jsonrpc": "2.0", "id": 1, "method": method, "params": params}
    )
    if reply.get("jsonrpc") != "2.0" or reply.get("id") != 1 or "result" not in reply:
        raise ValueError(f"unexpected JSON-RPC response: {reply}")
    return reply["result"]


def expect(value, expected):
    if value != expected:
        raise ValueError(f"expected {expected!r}, got {value!r}")
    return value


def evm_latest_block():
    block = evm_request("eth_getBlockByNumber", ["latest", False])
    block_time = datetime.fromtimestamp(int(block["timestamp"], 16), timezone.utc)
    return {"height": int(block["number"], 16), "time_utc": block_time.isoformat()}


def evm_sha256():
    # EVM SHA-256 precompile at protocol address 2, using synthetic bytes "abc".
    call = {"to": "0x0000000000000000000000000000000000000002", "data": "0x616263"}
    result = evm_request("eth_call", [call, "latest"])
    return expect(result, "0x" + hashlib.sha256(b"abc").hexdigest())


def hub_status():
    status = fetch_json(HUB_STATUS)["result"]
    sync = status["sync_info"]
    return {
        "network": expect(status["node_info"]["network"], "mechain_400-1"),
        "height": int(sync["latest_block_height"]),
        "time_utc": sync["latest_block_time"],
        "catching_up": sync["catching_up"],
    }


def page(url):
    request = Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urlopen(request, timeout=10) as response:
        if response.headers.get_content_type() != "text/html":
            raise ValueError(f"unexpected content type: {response.headers.get_content_type()}")
        return {"status": response.status, "url": response.geturl()}


def main():
    checks = {
        "eth_chainId": lambda: expect(evm_request("eth_chainId", []), "0x190"),
        "eth_getBlockByNumber(latest)": evm_latest_block,
        "eth_call(SHA-256)": evm_sha256,
        "Hub CometBFT /status": hub_status,
        "Hub REST node_info": lambda: expect(
            fetch_json(HUB_REST + "/cosmos/base/tendermint/v1beta1/node_info")[
                "default_node_info"
            ]["network"],
            "mechain_400-1",
        ),
        "Hub CosmWasm upload permission": lambda: fetch_json(
            HUB_REST + "/cosmwasm/wasm/v1/codes/params"
        )["params"]["code_upload_access"]["permission"],
        "Explorer page": lambda: page(EXPLORER),
        "Faucet page": lambda: page(FAUCET),
    }
    print(f"Probe started UTC {datetime.now(timezone.utc).isoformat(timespec='seconds')}", flush=True)
    failed = False
    for name, probe in checks.items():
        try:
            print(f"OK {name}: {json.dumps(probe())}", flush=True)
        except (OSError, KeyError, ValueError, TypeError) as error:
            print(f"FAIL {name}: {error}", flush=True)
            failed = True
    return int(failed)


if __name__ == "__main__":
    raise SystemExit(main())
