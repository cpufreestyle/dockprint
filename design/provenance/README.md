# Dockprint provenance UX

This interactive design preview covers registering a fingerprint, verifying a file, inspecting record history, and revoking a registration. It uses sample filenames, fingerprints, and in-memory events. Reload to reset the samples.

## Open the preview

From the repository root, serve the design folder with Python and open `http://127.0.0.1:8080` in a browser.

```sh
python -m http.server 8080 --bind 127.0.0.1 --directory design/provenance
```

| Screen | Review path |
| --- | --- |
| Register | Use `harbor-cut.mp4`, review the fingerprint, connect the sample wallet, then register. Open **Preview scenarios** to reject the connection or transaction, simulate the wrong network or an unavailable registry, or hold the transaction pending. Use **Confirm pending transaction** to complete a held transaction. |
| Verify | Select `tide-lines.mp4` for an active registration, `pier-timelapse.mp4` for a revoked registration, or `breakwater.mp4` for a missing record. An expected fingerprint that differs from the sample produces a local mismatch before the registry lookup. Run a lookup with **Registry connection unavailable** to see retry guidance while retaining the local fingerprint. |
| History | Inspect the selected fingerprint and its activity. The history link from a result selects that record. A new registration appears after confirmation. |
| Revoke | Open an active record from History, connect the sample publisher wallet, and open the confirmation dialog. Cancel or press Escape to return to the record. Confirm to see the pending and confirmed states. The record stays in History with both events, and Verify reports it as revoked. |

The application design keeps file bytes and names local and reads registry data by fingerprint. Registration submits the fingerprint through the publisher’s wallet. Verification uses a read without requiring a wallet. In the preview, a content security policy blocks network connections and form submissions. The preview never opens actual video files or reaches a wallet or registry.

The preview shows that a match links exact bytes to a registry record. The provenance note on every screen states that the record does not establish authorship or copyright ownership.

## Follow-on interface decisions

The wallet UI requires the verified network configuration, the ABI and deployment address, and a way to determine whether the connected account can revoke the selected record. Error handling must distinguish a request rejected before submission, a pending transaction, and a submitted transaction that fails or whose status cannot be read. Only confirmed events should change the record state. Network parameters, wallet behavior, registry reads and writes, and live file hashing are outside this design preview.

## Reproduce the checks

From a PowerShell session at the repository root, install the review dependencies in a sibling directory. Chromium must be installed for Playwright. The check starts and stops its own loopback server. Omit the final path to skip screenshot capture.

```powershell
npm install --prefix ../.ux-check --no-audit --no-fund --no-package-lock playwright@1.57.0 axe-core@4.11.0
../.ux-check/node_modules/.bin/playwright.cmd install chromium
$env:NODE_PATH = (Resolve-Path ../.ux-check/node_modules).Path
node --check design/provenance/preview.js
node design/provenance/check.cjs ../.ux-check/screenshots
git diff --check
```

The check exercises the wallet and verification states, registration and revocation history, keyboard skip and dialog behavior, layout at four viewport widths, automated axe-core rules, and browser request isolation. Manual screen-reader and cross-browser checks, production integration, and network transactions are outside this evidence.
