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
const recordButtons = new Map();
const sections = ['register', 'verify', 'history'];
let selectedRecord = 'tide';
let selectedVerification;
let localVerification;
let verificationHash;
let verificationLookup;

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
  const page = location.hash.slice(1).split('/')[0];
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
  return `${samples[id].name} · Sample publisher`;
}

function recordDigest(id) {
  return samples[id].digest;
}

function selectRecord(id) {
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
    const history = element('a', '');
    history.className = 'text-link';
    history.href = '#history/' + record.digest + '/' + record.publisher;
    history.setAttribute('aria-label', 'View record history for ' + record.publisher);
    history.append(element('code', record.publisher));
    item.append(element('strong', record.status === 'active' ? 'Active' : 'Revoked'), history);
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

byId('verify-history').addEventListener('click', () => {
  selectRecord(selectedVerification);
  byId('sample-history').open = true;
});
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

window.addEventListener('hashchange', () => showPage(true));
window.addEventListener('pagehide', () => {
  cancelHashing();
  verificationHash?.abort();
  if (verificationLookup) resetVerification();
});
showPage(false);
renderHistory();
