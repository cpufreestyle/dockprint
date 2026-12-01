'use strict';

import { createFileFingerprinter } from './fingerprint.js';
import { lookupRegistration } from './registry-lookup.js';

const byId = (id) => document.getElementById(id);
const samples = {
  harbor: { name: 'harbor-cut.mp4', digest: '4d8190ec0eb4ae4b16b7ed34068b6ca1ad0f2053e91b9e7f16a778f4ff2921f1' },
  tide: { name: 'tide-lines.mp4', digest: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855' },
  pier: { name: 'pier-timelapse.mp4', digest: '20736d8c469aa7536f26681134ca7dc58dde89ad82fd51c4a278fa5bf718ade4' },
  breakwater: { name: 'breakwater.mp4', digest: '9683d0ec3a9507917b7fb26a0ba25b16c8c7754be92fa51cabd493c2cfb6e4d5' },
};

const records = new Map([['tide', ['Registered']], ['pier', ['Registered', 'Revoked']]]);
const recordMeta = new Map();
const recordButtons = new Map();
const sections = ['register', 'verify', 'history'];
const dialog = byId('revoke-dialog');
let selectedRecord = 'tide';
let selectedVerification;
let registration = { key: null, digest: null };
let localVerification;
let verificationHash;
let verificationLookup;
let walletConnected = false;
let transaction;

let activeController;

function createHasher(preload = false) {
  let fingerprinterPromise;
  function getFingerprinter() {
    fingerprinterPromise ??= createFileFingerprinter().catch((error) => {
      fingerprinterPromise = undefined;
      throw error;
    });
    return fingerprinterPromise;
  }
  if (preload) getFingerprinter().catch(() => {});
  return async (file, signal, onProgress) => {
    const fingerprinter = await getFingerprinter();
    return fingerprinter.hashFile(file, { signal, onProgress });
  };
}

const hashRegistrationFile = createHasher();
const hashVerificationFile = createHasher(true);

async function fingerprintFile(file, onProgress) {
  activeController?.abort();
  const controller = new AbortController();
  activeController = controller;
  try {
    return await hashRegistrationFile(file, controller.signal, onProgress);
  } finally {
    if (activeController === controller) activeController = undefined;
  }
}

function cancelHashing() {
  activeController?.abort();
  activeController = undefined;
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GiB`;
}

function showPage(moveFocus) {
  const page = location.hash.slice(1);
  if (page === 'main') return;
  const active = sections.includes(page) ? page : 'register';
  for (const section of sections) {
    byId(section).hidden = section !== active;
    const link = document.querySelector(`nav a[href="#${section}"]`);
    if (section === active) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  document.title = `Dockprint | ${byId(`${active}-title`).textContent}`;
  if (moveFocus) byId(`${active}-title`).focus();
}

function element(tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

function notice(node, title, description, tone = '', digest) {
  node.dataset.tone = tone;
  node.replaceChildren();
  if (!title) return;
  const titleTag = node.id === 'verification-status' ? 'h2' : 'strong';
  node.append(element(titleTag, title), element('p', description));
  if (digest) node.append(element('code', digest));
}

function recordState(id) {
  const events = records.get(id);
  return events?.at(-1) === 'Revoked' ? 'Revoked' : 'Active';
}

function recordLabel(id) {
  const meta = recordMeta.get(id);
  if (meta) return `${meta.name} · This device`;
  return `${samples[id].name} · Sample publisher`;
}

function recordDigest(id) {
  return recordMeta.get(id)?.digest ?? samples[id].digest;
}

function updateActions() {
  const register = byId('register-action');
  const registered = registration.key !== null && records.has(registration.key);
  register.disabled = !registration.digest || Boolean(transaction) || registered;
  if (registered) register.textContent = 'Registration complete';
  else register.textContent = walletConnected ? 'Register fingerprint' : 'Connect wallet';

  const revoke = byId('revoke-action');
  revoke.hidden = recordState(selectedRecord) === 'Revoked';
  revoke.disabled = Boolean(transaction);
  revoke.textContent = walletConnected ? 'Revoke registration' : 'Connect wallet to revoke';
  byId('advance').disabled = transaction?.phase !== 'pending' || !transaction.manual;
}

function selectRecord(id) {
  if (selectedRecord !== id) notice(byId('revoke-status'));
  selectedRecord = id;
  renderHistory();
}

function renderHistory() {
  for (const [id] of records) {
    if (!recordButtons.has(id)) {
      const button = element('button', '');
      button.type = 'button';
      button.className = 'record-choice';
      button.append(element('strong', recordLabel(id).split(' · ')[0]), element('small', ''));
      button.addEventListener('click', () => selectRecord(id));
      recordButtons.set(id, button);
      byId('record-list').append(button);
    }
    const button = recordButtons.get(id);
    button.lastElementChild.textContent = recordState(id);
    button.setAttribute('aria-pressed', String(id === selectedRecord));
  }
  byId('record-title').textContent = recordLabel(selectedRecord).split(' · ')[0];
  byId('record-state').textContent = recordLabel(selectedRecord);
  byId('record-digest').textContent = recordDigest(selectedRecord);
  byId('record-events').replaceChildren(...records.get(selectedRecord).map((event) => element('li', `${event} by the publisher`)));
  if (transaction?.action === 'revoke' && transaction.record === selectedRecord) {
    if (transaction.phase === 'pending') showTransactionPending();
    else notice(byId('revoke-status'), 'Check your wallet', 'Approve the revocation request in your wallet.');
  }
  updateActions();
}

function connectWallet(status, instruction) {
  const mode = byId('transaction-mode').value;
  if (mode === 'rejected') {
    notice(status, 'Wallet connection declined', 'Connect your wallet again when you’re ready.', 'warning');
    return;
  }
  if (mode === 'network') {
    notice(status, 'Wrong wallet network', 'Switch to the registry network in your wallet, then try again.', 'warning');
    return;
  }
  walletConnected = true;
  updateActions();
  notice(status, 'Wallet connected', instruction);
}

function showTransactionPending() {
  notice(transaction.status, 'Transaction pending', 'The request was submitted. Wait for confirmation before trying again.', 'warning');
}

function completeTransaction() {
  const { action, record, status } = transaction;
  transaction = undefined;
  byId('scenario-status').textContent = 'Sample transaction confirmed.';
  if (action === 'register') {
    records.set(record, ['Registered']);
    recordMeta.set(record, { name: samples[record].name, digest: samples[record].digest });
    notice(status, 'Fingerprint registered', 'The registration is now in history.');
    byId('registration-history').hidden = false;
  } else {
    records.get(record).push('Revoked');
    if (selectedRecord === record) {
      notice(status, 'Registration revoked', 'Both events are preserved in the activity history.');
    }
  }
  renderHistory();
  if (selectedVerification === record) resetVerification();
}

function requestTransaction(action, record, status) {
  const mode = byId('transaction-mode').value;
  byId('scenario-status').textContent = '';
  if (mode === 'network') {
    notice(status, 'Wrong wallet network', 'Switch to the registry network in your wallet, then try again.', 'warning');
    return;
  }
  if (mode === 'rpc') {
    notice(status, 'Registry connection unavailable', 'The request wasn’t submitted. Try again when the connection recovers.', 'error');
    return;
  }
  transaction = { action, record, status, phase: 'wallet', manual: mode === 'pending' };
  notice(status, 'Check your wallet', `Approve the ${action === 'revoke' ? 'revocation' : 'registration'} request in your wallet.`);
  updateActions();
  window.setTimeout(() => {
    const recordIsVisible = action === 'register' || selectedRecord === record;
    if (mode === 'rejected') {
      transaction = undefined;
      if (recordIsVisible) notice(status, 'Wallet request rejected', 'The record is unchanged. Try again when you’re ready.', 'warning');
    } else {
      transaction.phase = 'pending';
      if (recordIsVisible) showTransactionPending();
      byId('scenario-status').textContent = 'A sample transaction is pending.';
      if (mode === 'success') window.setTimeout(completeTransaction, 550);
    }
    updateActions();
  }, 450);
}

function resetVerification() {
  verificationLookup?.abort();
  verificationLookup = undefined;
  selectedVerification = undefined;
  byId('verify-history').hidden = true;
  byId('verify-action').disabled = Boolean(verificationHash);
  showVerification('Ready to verify', 'Choose a video to compare its fingerprint with registry records.');
}

function showVerification(title, description, tone = '', digest) {
  const result = byId('verification-status');
  result.parentElement.dataset.tone = tone;
  notice(result, title, description, tone, digest);
}

function showRegistryResult(result, digest) {
  if (result.kind === 'unavailable') {
    const description = result.reason === 'unsupported-deployment'
      ? 'This app could not verify a supported registry deployment. Your local fingerprint is ready.'
      : 'The registry lookup could not be completed. Your local fingerprint is ready. Try again when the connection recovers.';
    showVerification('Registry result unknown', description, 'error', digest);
    return;
  }
  const block = `Registry block ${result.snapshot.blockNumber}.`;
  if (result.kind === 'not-registered') {
    showVerification('No registration found', `The registry has no record for this exact fingerprint. ${block}`, 'warning', digest);
    return;
  }

  const multiple = result.records.length > 1;
  const active = result.records[0].status === 'active';
  const title = multiple ? 'Multiple publisher registrations found'
    : active ? 'Active registration found' : 'Registration revoked';
  const description = multiple
    ? `This fingerprint matches ${result.records.length} publishers. Each registration has its own status. ${block}`
    : `This file’s fingerprint matches a publisher’s ${active ? 'active' : 'revoked'} registration. ${block}`;
  showVerification(title, description, multiple || !active ? 'warning' : '', digest);
  const list = element('ul', '');
  list.className = 'publisher-records';
  list.setAttribute('aria-label', 'Matching publisher registrations');
  for (const record of result.records) {
    const item = element('li', '');
    item.append(element('strong', record.status === 'active' ? 'Active' : 'Revoked'), element('code', record.publisher));
    list.append(item);
  }
  byId('verification-status').append(list);
}

async function verify(event) {
  event.preventDefault();
  if (verificationHash || verificationLookup) return;
  resetVerification();
  const expected = byId('expected');
  const input = expected.value.trim();
  if (input && !/^(?:0x)?[0-9a-f]{64}$/i.test(input)) {
    expected.setAttribute('aria-invalid', 'true');
    byId('expected-error').hidden = false;
    expected.focus();
    return;
  }

  const expectedDigest = input ? `0x${input.toLowerCase().replace(/^0x/, '')}` : '';
  const sampleKey = byId('verify-file').value;
  const digest = localVerification ?? (sampleKey ? `0x${samples[sampleKey].digest}` : undefined);
  if (!digest) {
    showVerification('Nothing to verify', 'Choose a video on this device or try a sample video.', 'warning');
    return;
  }

  if (expectedDigest && expectedDigest !== digest) {
    showVerification('Fingerprint mismatch',
      'This fingerprint differs from the one you entered. Check the fingerprint and the file version.', 'error', digest);
    return;
  }
  if (sampleKey) {
    if (byId('verify-mode').value === 'rpc') {
      showVerification('Sample registry unavailable', 'Try the sample lookup again with the registry available.', 'error', digest);
    } else if (!records.has(sampleKey)) {
      showVerification('No sample registration found', 'The demonstration dataset has no record for this sample.', 'warning', digest);
    } else {
      selectedVerification = sampleKey;
      const state = recordState(sampleKey);
      showVerification(`${state} sample registration`, 'This result comes from the demonstration dataset.',
        state === 'Revoked' ? 'warning' : '', digest);
      byId('verify-history').hidden = false;
    }
    return;
  }

  const controller = new AbortController();
  verificationLookup = controller;
  byId('verify-action').disabled = true;
  showVerification('Checking the registry', 'Looking up this fingerprint.', '', digest);
  const result = await lookupRegistration(digest, controller.signal);
  if (verificationLookup !== controller) return;
  verificationLookup = undefined;
  byId('verify-action').disabled = false;
  showRegistryResult(result, digest);
}

function setRegistration(key, name, digest, hint) {
  registration = { key, digest };
  byId('registration-file').textContent = name;
  byId('registration-file-hint').textContent = hint;
  byId('hash-status').textContent = 'Fingerprint ready.';
  byId('fingerprint-empty').hidden = true;
  byId('registration-digest').textContent = digest;
  byId('registration-digest').hidden = false;
  updateActions();
}

byId('sample').addEventListener('click', () => {
  byId('sample').disabled = true;
  byId('registration-file').textContent = samples.harbor.name;
  byId('hash-status').textContent = 'Preparing the fingerprint…';
  window.setTimeout(() => {
    setRegistration('harbor', samples.harbor.name, `0x${samples.harbor.digest}`, 'Sample file for this preview');
    byId('sample').textContent = 'Sample selected';
  }, 350);
});

byId('local-video').addEventListener('change', async (event) => {
  const file = event.target.files?.[0];
  if (!file) return;
  const status = byId('hash-status');
  status.textContent = `Preparing the fingerprint worker… (${formatBytes(file.size)})`;
  byId('registration-file').textContent = file.name;
  byId('registration-file-hint').textContent = 'On this device — never uploaded';
  byId('fingerprint-empty').hidden = true;
  byId('registration-digest').hidden = true;
  byId('registration-history').hidden = true;
  registration = { key: null, digest: null };
  updateActions();
  try {
    const fingerprint = await fingerprintFile(file, ({ bytesHashed, totalBytes }) => {
      const percent = totalBytes ? Math.floor((bytesHashed / totalBytes) * 100) : 0;
      status.textContent = `Computing fingerprint… ${percent}% (${formatBytes(bytesHashed)} / ${formatBytes(totalBytes)})`;
    });
    samples.local = { name: file.name, digest: fingerprint.replace(/^0x/, '') };
    setRegistration('local', file.name, fingerprint, 'On this device — never uploaded');
  } catch (error) {
    status.textContent = error?.name === 'AbortError'
      ? 'Fingerprinting was cancelled. Select the file again to retry.'
      : 'Could not read the file. Select it again and retry.';
    byId('registration-file').textContent = 'No video selected';
    byId('fingerprint-empty').hidden = false;
  }
});

byId('register-action').addEventListener('click', () => {
  const status = byId('register-status');
  if (!walletConnected) connectWallet(status, 'Review the fingerprint and continue when you’re ready.');
  else requestTransaction('register', registration.key, status);
});

byId('registration-history').addEventListener('click', () => selectRecord(registration.key));
byId('verify-history').addEventListener('click', () => selectRecord(selectedVerification));
byId('verify-form').addEventListener('submit', verify);
byId('verify-file').addEventListener('change', () => {
  verificationHash?.abort();
  verificationHash = undefined;
  byId('verify-local').value = '';
  localVerification = undefined;
  byId('verify-local-digest').hidden = true;
  byId('verify-hash-status').textContent = '';
  resetVerification();
});
byId('expected').addEventListener('input', (event) => {
  event.target.removeAttribute('aria-invalid');
  byId('expected-error').hidden = true;
  resetVerification();
});

byId('verify-local').addEventListener('change', async (event) => {
  verificationHash?.abort();
  const file = event.target.files?.[0];
  const status = byId('verify-hash-status');
  verificationHash = file ? new AbortController() : undefined;
  localVerification = undefined;
  byId('verify-local-digest').hidden = true;
  resetVerification();
  if (!file) {
    status.textContent = '';
    return;
  }
  byId('verify-file').value = '';
  const controller = verificationHash;
  status.textContent = `Computing fingerprint… (${formatBytes(file.size)})`;
  try {
    const fingerprint = await hashVerificationFile(file, controller.signal, ({ bytesHashed, totalBytes }) => {
      if (verificationHash !== controller) return;
      const percent = totalBytes ? Math.floor((bytesHashed / totalBytes) * 100) : 0;
      status.textContent = `Computing fingerprint… ${percent}% (${formatBytes(bytesHashed)} / ${formatBytes(totalBytes)})`;
    });
    if (verificationHash !== controller) return;
    localVerification = fingerprint;
    byId('verify-local-digest').textContent = fingerprint;
    byId('verify-local-digest').hidden = false;
    status.textContent = 'Fingerprint ready.';
  } catch (error) {
    if (verificationHash !== controller) return;
    status.textContent = error?.name === 'AbortError'
      ? 'Fingerprinting was cancelled. Select the file again to retry.'
      : 'Could not read the file. Select it again and retry.';
  } finally {
    if (verificationHash === controller) {
      verificationHash = undefined;
      byId('verify-action').disabled = false;
    }
  }
});

byId('revoke-action').addEventListener('click', () => {
  if (!walletConnected) {
    connectWallet(byId('revoke-status'), 'Review the record before continuing to revocation.');
    return;
  }
  byId('revoke-file').textContent = recordLabel(selectedRecord).split(' · ')[0];
  dialog.showModal();
});
byId('cancel-revoke').addEventListener('click', () => dialog.close());
byId('confirm-revoke').addEventListener('click', () => {
  dialog.close();
  byId('record-title').focus();
  requestTransaction('revoke', selectedRecord, byId('revoke-status'));
});
byId('advance').addEventListener('click', () => {
  if (transaction?.phase === 'pending' && transaction.manual) completeTransaction();
});

window.addEventListener('hashchange', () => showPage(true));
window.addEventListener('pagehide', () => {
  cancelHashing();
  verificationHash?.abort();
  if (verificationLookup) resetVerification();
});
showPage(false);
renderHistory();
