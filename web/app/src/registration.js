import { createFileFingerprinter } from './fingerprint.js';
import { observeRegistration, registryDeployment, submitRegistration, testnet } from './registration-rpc.js';
import { connectWallet, onWalletChange, refreshWallet, wallet } from './wallet.js';
import './history.js';

const byId = (id) => document.getElementById(id);
const deployment = registryDeployment(DOCKPRINT_REGISTRY_DEPLOYMENT);
const fileInput = byId('local-video');
const digestView = byId('registration-digest');
const hashStatus = byId('hash-status');
const walletStatus = byId('wallet-status');
const registerStatus = byId('register-status');
const connect = byId('connect-wallet');
const register = byId('register-action');
const check = byId('check-registration');
const completed = new Set();
const key = ({ publisher, digest }) => `${publisher}:${digest}`;

let fingerprinter;
let selection;
let digest;
let attempt;
let checking = false;
let timer;

byId('registration-network').textContent = `${testnet.name} (400)`;
byId('registration-availability').textContent = deployment
  ? ''
  : 'Registration is unavailable until a verified testnet registry is configured. You can still calculate a fingerprint.';

function render() {
  const { publisher, chain, connecting } = wallet;
  walletStatus.textContent = wallet.message || (publisher
    ? chain !== testnet.chainId ? 'Switch to ME Network Beta Testnet in your wallet.'
      : 'Wallet connected. Review the fingerprint and publisher before registering.'
    : '');
  byId('registration-publisher').textContent = publisher ?? 'No wallet connected';
  connect.hidden = Boolean(publisher);
  connect.disabled = connecting;
  const alreadyRegistered = completed.has(key({ publisher, digest }));
  const unresolved = ['signing', 'pending', 'unknown'].includes(attempt?.kind);
  register.disabled = !deployment || !digest || !publisher || chain !== testnet.chainId
    || connecting || unresolved || alreadyRegistered;
  register.textContent = alreadyRegistered ? 'Fingerprint already registered' : 'Register fingerprint';
  check.hidden = !(unresolved && attempt.hash);
  check.disabled = checking || chain !== testnet.chainId;
}

connect.addEventListener('click', connectWallet);
onWalletChange(render);

fileInput.addEventListener('change', async () => {
  selection?.abort();
  const controller = new AbortController();
  selection = controller;
  const file = fileInput.files?.[0];
  digest = undefined;
  digestView.textContent = '';
  digestView.hidden = true;
  byId('fingerprint-empty').hidden = Boolean(file);
  byId('registration-file').textContent = file?.name ?? 'No video selected';
  hashStatus.textContent = file ? 'Preparing the fingerprint worker…' : '';
  render();
  if (!file) return;

  try {
    fingerprinter ??= createFileFingerprinter().catch((error) => {
      fingerprinter = undefined;
      throw error;
    });
    const client = await fingerprinter;
    if (controller.signal.aborted) return;
    const result = await client.hashFile(file, {
      signal: controller.signal,
      onProgress: ({ bytesHashed, totalBytes }) => {
        if (controller.signal.aborted) return;
        const percent = totalBytes ? Math.floor((bytesHashed / totalBytes) * 100) : 0;
        hashStatus.textContent = `Computing fingerprint… ${percent}%`;
      },
    });
    if (controller.signal.aborted) return;
    digest = result;
    digestView.textContent = digest;
    digestView.hidden = false;
    hashStatus.textContent = 'Fingerprint ready.';
  } catch {
    if (controller.signal.aborted) return;
    hashStatus.textContent = 'Could not read the file. Select it again to retry.';
    byId('fingerprint-empty').hidden = false;
  }
  render();
});

const messages = {
  signing: ['Registration approval', 'Review the request in your wallet when prompted.'],
  pending: ['Transaction pending', 'The wallet submitted the transaction. Waiting for registry confirmation.'],
  rejected: ['Wallet request rejected', 'You can choose to register again when ready.'],
  'wrong-chain': ['Wrong wallet network', 'Switch to ME Network Beta Testnet and review again.'],
  'review-changed': ['Registration review changed', 'Review the current wallet and fingerprint before retrying.'],
  'unsupported-deployment': ['Registry unavailable', 'The contract could not be verified on this network.'],
  'already-registered': ['Fingerprint already registered', 'This publisher already has a record for this fingerprint.'],
  'preflight-failed': ['Registration could not be prepared', 'Check the wallet network and try again.'],
  unknown: ['Transaction outcome unknown', 'Check wallet activity before submitting again.'],
  failed: ['Transaction failed', 'The transaction reverted on-chain.'],
  confirmed: ['Fingerprint registered', 'The confirmed transaction contains the registration for this publisher and fingerprint.'],
};

function showAttempt(request, outcome) {
  attempt = { request, ...outcome };
  const { kind, hash } = attempt;
  if (kind === 'confirmed' || kind === 'already-registered') completed.add(key(request));
  const [title, description] = messages[kind];
  const heading = document.createElement('strong');
  heading.textContent = title;
  const detail = document.createElement('p');
  detail.textContent = description;
  const fingerprint = document.createElement('code');
  fingerprint.textContent = request.digest;
  const account = document.createElement('code');
  account.textContent = request.publisher;
  registerStatus.dataset.tone = kind === 'confirmed' ? '' : kind === 'failed' ? 'error' : 'warning';
  registerStatus.replaceChildren(heading, detail, fingerprint, account);
  if (hash) {
    const tx = document.createElement('code');
    tx.textContent = `Transaction hash ${hash}`;
    registerStatus.append(tx);
  }
  if (kind === 'confirmed') {
    const history = document.createElement('a');
    history.className = 'text-link';
    history.href = `#history/${request.digest}/${request.publisher}`;
    history.textContent = 'View record history';
    registerStatus.append(history);
  }
  render();
}

async function checkReceipt() {
  clearTimeout(timer);
  if (checking || !attempt?.hash || !['pending', 'unknown'].includes(attempt.kind)) return;
  checking = true;
  render();
  const { request, hash, deadline } = attempt;
  const revision = wallet.chainRevision;
  const outcome = await observeRegistration(wallet.provider, deployment, request, hash, () => revision === wallet.chainRevision);
  checking = false;
  const withinWindow = performance.now() < deadline;
  const expired = !withinWindow && outcome.kind === 'pending';
  showAttempt(request, { ...outcome, kind: expired ? 'unknown' : outcome.kind, deadline });
  if (withinWindow && ['pending', 'unknown'].includes(outcome.kind)) {
    timer = setTimeout(checkReceipt, 5_000);
  }
}

register.addEventListener('click', async () => {
  if (register.disabled) return;
  const request = { publisher: wallet.publisher, digest };
  const revision = wallet.revision;
  const fileReview = selection;
  showAttempt(request, { kind: 'signing' });
  const outcome = await submitRegistration(wallet.provider, deployment, request, () =>
    revision === wallet.revision && fileReview === selection && !byId('register').hidden);
  showAttempt(request, { ...outcome, deadline: performance.now() + 120_000 });
  if (outcome.kind === 'pending') void checkReceipt();
});

check.addEventListener('click', checkReceipt);
window.addEventListener('pagehide', () => {
  selection?.abort();
  clearTimeout(timer);
});
window.addEventListener('pageshow', (event) => {
  if (event.persisted && wallet.provider) {
    void refreshWallet();
    if (attempt?.hash) void checkReceipt();
  }
});
render();
