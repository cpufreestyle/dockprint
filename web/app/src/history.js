import { lookupRegistration, matchesVerificationDeployment, readRecordHistory } from './registry-lookup.js';
import { observeRevocation, registryDeployment, submitRevocation, testnet } from './registration-rpc.js';
import { connectWallet, onWalletChange, wallet } from './wallet.js';

const byId = (id) => document.getElementById(id);
const deployment = registryDeployment(DOCKPRINT_REGISTRY_DEPLOYMENT);
const canWrite = deployment && matchesVerificationDeployment(testnet.chainId, deployment.address, deployment.codeHash);
const dialog = byId('revoke-dialog');
const form = byId('history-form');
const detail = byId('live-record');
const revoke = byId('revoke-action');
const connect = byId('history-connect');
const check = byId('check-revocation');
const lookupStatus = byId('history-status');
const recordList = byId('live-record-list');
const attempts = new Map();
const key = ({ publisher, digest }) => publisher + ':' + digest;
const unresolved = (attempt) => ['signing', 'pending', 'unknown'].includes(attempt?.kind);
const recordedRevocation = (attempt) => ['confirmed', 'already-revoked', 'observed-revoked'].includes(attempt?.kind);
const historyRoute = /^#history\/(0x[0-9a-f]{64})(?:\/(0x[0-9a-f]{40}))?$/;
const onHistoryPage = () => location.hash === '#history' || historyRoute.test(location.hash);

let records = [];
let selected;
let snapshot;
let evidence;
let lookupController;
let evidenceController;
let review;
let timer;

const messages = {
  signing: ['Revocation approval', 'Review the request in your wallet when prompted.'],
  pending: ['Revocation pending', 'Waiting for the registry transaction to confirm.'],
  rejected: ['Wallet request rejected', 'You can review the revocation and try again.'],
  'wrong-chain': ['Wrong wallet network', 'Switch to ME Network Beta Testnet to continue.'],
  'review-changed': ['Revocation review changed', 'Review the record and connected wallet before trying again.'],
  'unsupported-deployment': ['Registry unavailable', 'The wallet could not verify the configured registry.'],
  'registration-missing': ['Registration missing', 'The wallet could not find this record. Refresh the registry lookup.'],
  'already-revoked': ['Registration already revoked', 'The wallet found an earlier revocation. Refresh the registry lookup for its history.'],
  unauthorized: ['Publisher required', 'Only the registering publisher can revoke this record.'],
  'preflight-failed': ['Revocation could not be prepared', 'Check the wallet network and try again.'],
  unknown: ['Revocation outcome unknown', 'Check your wallet activity before submitting again.'],
  failed: ['Revocation transaction failed', 'The submitted transaction reverted on-chain.'],
  confirmed: ['Revocation confirmed', 'The canonical wallet receipt contains the matching revocation event.'],
  'observed-revoked': ['Revocation found in registry', 'The registry shows a canonical revocation. Check wallet activity for the original request.'],
};

function element(tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

function canRevoke() {
  if (!canWrite || !onHistoryPage() || selected?.status !== 'active' || lookupController
      || wallet.connecting || wallet.chain !== testnet.chainId || wallet.publisher !== selected.publisher) return false;
  const attempt = attempts.get(key(selected));
  const [, digest, publisher] = location.hash.match(historyRoute) ?? [];
  if ((digest && digest !== selected.digest) || (publisher && publisher !== selected.publisher)) return false;
  return !unresolved(attempt) && !recordedRevocation(attempt);
}

function closeReview() {
  review = undefined;
  if (dialog.open) dialog.close();
}

function renderActions() {
  if (!selected) return;
  const attempt = attempts.get(key(selected));
  const eligible = canRevoke();
  if (review && (!eligible || review.revision !== wallet.revision || review.record !== selected)) closeReview();
  connect.hidden = !canWrite || Boolean(wallet.publisher) || selected.status !== 'active';
  connect.disabled = wallet.connecting;
  revoke.hidden = !eligible;
  check.hidden = !(unresolved(attempt) && attempt.hash);
  check.disabled = Boolean(attempt?.checking) || wallet.chain !== testnet.chainId;
  const status = byId('history-wallet-status');
  status.textContent = '';
  if (selected.status === 'active' && !recordedRevocation(attempt)) {
    if (!canWrite) status.textContent = 'Revocation requires matching verified registry and wallet configurations.';
    else if (wallet.message) status.textContent = wallet.message;
    else if (!wallet.publisher) status.textContent = 'Connect the registering publisher’s wallet to revoke.';
    else if (wallet.chain !== testnet.chainId) status.textContent = 'Switch to ME Network Beta Testnet in your wallet.';
    else if (wallet.publisher !== selected.publisher) status.textContent = 'Switch to the registering publisher’s account to revoke.';
  }

  const notice = byId('revoke-status');
  notice.replaceChildren();
  if (!attempt) return;
  const [title, description] = messages[attempt.kind];
  notice.dataset.tone = attempt.kind === 'confirmed' ? '' : attempt.kind === 'failed' ? 'error' : 'warning';
  notice.append(element('strong', title), element('p', description));
  if (attempt.hash) notice.append(element('code',
    (attempt.kind === 'observed-revoked' ? 'Original transaction hash ' : 'Transaction hash ') + attempt.hash));
  if (attempt.kind === 'confirmed') notice.append(element('code', 'Block hash ' + attempt.blockHash));
}

function timelineEntry(title, timestamp, blockNumber, transactionHash, blockHash) {
  const entry = element('li', '');
  const date = new Date(Number(timestamp) * 1_000);
  const when = Number.isNaN(date.getTime()) ? timestamp + ' seconds since Unix epoch' : date.toISOString();
  entry.append(element('strong', title), element('div', when + ' · Block ' + blockNumber));
  if (transactionHash) entry.append(element('code', 'Transaction hash ' + transactionHash));
  if (blockHash) entry.append(element('code', 'Block hash ' + blockHash));
  return entry;
}

function renderTimeline() {
  const attempt = attempts.get(key(selected));
  const confirmed = attempt?.kind === 'confirmed' && selected.status === 'active';
  const readBehind = confirmed && snapshot.blockNumber < attempt.blockNumber;
  byId('live-record-state').textContent = (selected.status === 'revoked' ? 'Revoked' : 'Active')
    + ' at registry block ' + snapshot.blockNumber + '.';
  const status = byId('history-evidence-status');
  status.textContent = evidence?.kind === 'complete' ? '' : evidence
    ? 'Canonical event evidence is unavailable. Showing the stored record from the registry snapshot.'
    : 'Checking transaction evidence…';
  const events = evidence?.kind === 'complete' ? evidence.events : [];
  const items = [timelineEntry('Registered', selected.registeredAt, selected.registeredBlock,
    events[0]?.transactionHash, events[0]?.blockHash)];
  if (selected.status === 'revoked') {
    items.push(timelineEntry('Revoked', selected.revokedAt, selected.revokedBlock,
      events[1]?.transactionHash, events[1]?.blockHash));
  } else if (readBehind) {
    items.push(timelineEntry('Revoked · confirmed in wallet', attempt.timestamp, attempt.blockNumber,
      attempt.hash, attempt.blockHash));
    status.textContent = [status.textContent,
      'The registry snapshot is behind the wallet receipt. Find records again to refresh.'].filter(Boolean).join(' ');
  }
  if (confirmed && !readBehind) {
    status.textContent += ' The current read-only registry status and the wallet receipt differ. Refresh the lookup to reconcile them.';
  }
  byId('live-record-events').replaceChildren(...items);
}

async function selectRecord(record) {
  closeReview();
  evidenceController?.abort();
  selected = record;
  evidence = undefined;
  detail.hidden = !record;
  if (!record) return;
  for (const button of recordList.children) button.setAttribute('aria-pressed', String(button.dataset.publisher === record.publisher));
  byId('live-record-publisher').textContent = record.publisher;
  byId('live-record-digest').textContent = record.digest;
  renderTimeline();
  renderActions();
  const controller = new AbortController();
  evidenceController = controller;
  const result = await readRecordHistory(record, snapshot, controller.signal);
  if (evidenceController !== controller || controller.signal.aborted) return;
  evidence = result;
  const attempt = attempts.get(key(record));
  if (record.status === 'revoked' && result.kind === 'complete' && ['pending', 'unknown'].includes(attempt?.kind)) {
    showOutcome(record, { kind: 'observed-revoked', hash: attempt.hash });
    return;
  }
  renderTimeline();
}

async function loadHistory(digest, publisher, keepRecord = false) {
  closeReview();
  lookupController?.abort();
  const controller = new AbortController();
  lookupController = controller;
  if (keepRecord) {
    for (const button of recordList.children) button.disabled = true;
  } else {
    void selectRecord();
    recordList.replaceChildren();
    records = [];
  }
  renderActions();
  byId('history-digest').value = digest;
  lookupStatus.textContent = 'Looking up registrations…';
  const result = await lookupRegistration(digest, controller.signal);
  if (lookupController !== controller || controller.signal.aborted) return;
  lookupController = undefined;
  if (result.kind !== 'found') {
    for (const button of recordList.children) button.disabled = false;
    lookupStatus.textContent = result.kind === 'not-registered' ? 'No registrations found for this fingerprint.'
      : 'The registry lookup is unavailable. Check the deployment or try again later.';
    renderActions();
    return;
  }

  records = result.records;
  snapshot = result.snapshot;
  const buttons = records.map((record) => {
    const button = element('button', '');
    button.type = 'button';
    button.className = 'record-choice';
    button.dataset.publisher = record.publisher;
    button.append(element('code', record.publisher), element('small', record.status === 'active' ? 'Active' : 'Revoked'));
    button.addEventListener('click', () => {
      history.replaceState(null, '', '#history/' + digest + '/' + record.publisher);
      void selectRecord(record);
    });
    return button;
  });
  recordList.replaceChildren(...buttons);
  const requested = records.find((record) => record.publisher === publisher);
  lookupStatus.textContent = publisher && !requested ? 'No registration found for the requested publisher.' : '';
  void selectRecord(requested ?? (publisher ? undefined : records[0]));
}

function routeHistory() {
  closeReview();
  const [, digest, publisher] = location.hash.match(historyRoute) ?? [];
  if (digest) void loadHistory(digest, publisher);
}

function showOutcome(record, outcome) {
  attempts.set(key(record), outcome);
  if (selected && key(selected) === key(record)) {
    renderTimeline();
    renderActions();
  }
}

async function checkReceipt(record) {
  const attempt = attempts.get(key(record));
  if (!unresolved(attempt) || !attempt.hash || attempt.checking) return;
  attempt.checking = true;
  renderActions();
  const revision = wallet.chainRevision;
  const outcome = await observeRevocation(wallet.provider, deployment, record, attempt.hash,
    () => revision === wallet.chainRevision);
  if (attempts.get(key(record)) !== attempt) return;
  const withinWindow = performance.now() < attempt.deadline;
  if (!withinWindow && outcome.kind === 'pending') outcome.kind = 'unknown';
  showOutcome(record, { ...outcome, deadline: attempt.deadline });
  if (!onHistoryPage() || !selected || key(selected) !== key(record)) return;
  if (outcome.kind === 'confirmed' && !lookupController) {
    void loadHistory(record.digest, record.publisher, true);
  } else if (withinWindow && unresolved(outcome)) {
    clearTimeout(timer);
    timer = setTimeout(() => void checkReceipt(record), 5_000);
  }
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  const digest = '0x' + byId('history-digest').value.toLowerCase().replace(/^0x/, '');
  if (!/^0x[0-9a-f]{64}$/.test(digest)) return;
  const target = '#history/' + digest;
  if (location.hash === target) void loadHistory(digest);
  else location.hash = target;
});

connect.addEventListener('click', connectWallet);
revoke.addEventListener('click', () => {
  if (!canRevoke()) return;
  review = { record: selected, revision: wallet.revision, route: location.hash };
  byId('revoke-publisher').textContent = selected.publisher;
  byId('revoke-digest').textContent = selected.digest;
  byId('revoke-network').textContent = testnet.name;
  dialog.showModal();
});
byId('cancel-revoke').addEventListener('click', closeReview);
dialog.addEventListener('cancel', () => { review = undefined; });
byId('confirm-revoke').addEventListener('click', async () => {
  if (!review || !dialog.open || !canRevoke()) return;
  const { record, revision, route } = review;
  closeReview();
  byId('live-record-title').focus();
  showOutcome(record, { kind: 'signing' });
  const outcome = await submitRevocation(wallet.provider, deployment, record, () =>
    revision === wallet.revision && route === location.hash && selected === record);
  showOutcome(record, { ...outcome, deadline: performance.now() + 120_000 });
  if (outcome.kind === 'pending') void checkReceipt(record);
  else if (outcome.kind === 'already-revoked' && selected === record && onHistoryPage()) {
    void loadHistory(record.digest, record.publisher, true);
  }
});
check.addEventListener('click', () => {
  clearTimeout(timer);
  if (selected) void checkReceipt(selected);
});
onWalletChange(renderActions);
window.addEventListener('hashchange', routeHistory);
window.addEventListener('pagehide', () => {
  lookupController?.abort();
  lookupController = undefined;
  evidenceController?.abort();
  clearTimeout(timer);
  closeReview();
});
window.addEventListener('pageshow', (event) => {
  if (event.persisted) routeHistory();
});
routeHistory();
