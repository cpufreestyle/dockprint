# Local file fingerprinting

`createFileFingerprinter()` loads a dedicated module worker. Initialize one client
per file picker while the app is loading so it can accept new files offline once
the worker is ready. Serve `fingerprint.js` and `fingerprint.worker.js` from the
same directory and origin. The build bundles the worker and its pinned SHA-256
implementation into a single script. [@noble/hashes](https://github.com/paulmillr/noble-hashes)

```ts
const fingerprinter = await createFileFingerprinter();
const controller = new AbortController();
const fingerprint = await fingerprinter.hashFile(file, {
  signal: controller.signal,
  onProgress: ({ bytesHashed, totalBytes }) => updateProgress(bytesHashed, totalBytes),
});
```

The client hashes the exact bytes of a browser `File` and returns `0x` followed
by 64 lowercase hexadecimal digits, in SHA-256 output order. It excludes the
file name, MIME type, and timestamps from the input. The worker reads one slice
at a time, up to 1 MiB per read, and uses one incremental hash state. The files,
digests, and progress stay between the page and its dedicated worker. The module
makes no network requests after the worker loads and uses no persistent storage.

Call `controller.abort()` to cancel, or start another `hashFile()` call on the
same client to replace the current operation. The pending promise rejects on
cancellation, and later messages from that operation are ignored. Clear any
displayed result when the selection changes. If a disk read fails, surface the
retry message and ask the user to reselect the file. Call `dispose()` when the
picker is removed to release its worker.

## Reproduce the checks

From the repository root with Node 22 and npm 10 or 11:

```sh
npm --prefix web ci --ignore-scripts --no-audit --no-fund
npm exec --prefix web -- playwright install chromium
npm --prefix web test
```

The test also accepts `DOCKPRINT_CHROMIUM_CHANNEL=chrome` to use a local Chrome
installation. On Windows PowerShell, set `$env:DOCKPRINT_CHROMIUM_CHANNEL = 'chrome'`
before `npm --prefix web test`.

The fixture records browser requests and loopback HTTP requests after loading
its four static assets. It checks the digest offline against Node's SHA-256 over
268,435,473 synthetic disk bytes and instruments the worker's `FileReader` to
measure read size and concurrency. Those measurements describe application I/O
and exclude total browser process memory. The test applies a restrictive
Content Security Policy to both the page and the worker.
