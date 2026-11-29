'use strict';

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
const dialog = byId('revoke-dialog');
let selectedRecord = 'tide';
let selectedVerification;
let hasFingerprint = false;
let walletConnected = false;
let transaction;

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

function updateActions() {
  const register = byId('register-action');
  register.disabled = !hasFingerprint || Boolean(transaction) || records.has('harbor');
  if (records.has('harbor')) register.textContent = 'Registration complete';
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
      button.append(element('strong', samples[id].name), element('small', ''));
      button.addEventListener('click', () => selectRecord(id));
      recordButtons.set(id, button);
      byId('record-list').append(button);
    }
    const button = recordButtons.get(id);
    button.lastElementChild.textContent = recordState(id);
    button.setAttribute('aria-pressed', String(id === selectedRecord));
  }
  const sample = samples[selectedRecord];
  byId('record-title').textContent = sample.name;
  byId('record-state').textContent = `${recordState(selectedRecord)} · Sample publisher`;
  byId('record-digest').textContent = sample.digest;
  byId('record-events').replaceChildren(...records.get(selectedRecord).map((event) => element('li', `${event} by the sample publisher`)));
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
    notice(status, 'Fingerprint registered', 'The sample registration is now in history.');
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
  selectedVerification = undefined;
  const result = byId('verification-status');
  result.parentElement.dataset.tone = '';
  notice(result, 'Ready to verify', 'Choose a video to compare its fingerprint with registry records.');
  byId('verify-history').hidden = true;
}

function verify(event) {
  event.preventDefault();
  const expected = byId('expected');
  const expectedDigest = expected.value.trim().toLowerCase();
  if (expectedDigest && !/^[0-9a-f]{64}$/.test(expectedDigest)) {
    resetVerification();
    expected.setAttribute('aria-invalid', 'true');
    byId('expected-error').hidden = false;
    expected.focus();
    return;
  }
  selectedVerification = byId('verify-file').value;
  const { digest } = samples[selectedVerification];
  const result = byId('verification-status');
  byId('verify-history').hidden = true;

  let content;
  if (expectedDigest && expectedDigest !== digest) {
    content = ['Fingerprint mismatch', 'This file’s fingerprint differs from the one you entered. Check the fingerprint and the file version.', 'error'];
  } else if (byId('verify-mode').value === 'rpc') {
    content = ['Registry connection unavailable', 'The local fingerprint is ready. Try the registry lookup again when the connection recovers.', 'error'];
  } else if (!records.has(selectedVerification)) {
    content = ['No registration found', 'The registry has no record for this exact fingerprint.', 'warning'];
  } else {
    content = recordState(selectedVerification) === 'Revoked'
      ? ['Registration revoked', 'The fingerprint matches a record that the publisher revoked.', 'warning']
      : ['Active registration found', 'This file’s fingerprint matches an active registry record.', ''];
    byId('verify-history').hidden = false;
  }
  notice(result, ...content, digest);
  result.parentElement.dataset.tone = content[2];
}

byId('sample').addEventListener('click', () => {
  byId('sample').disabled = true;
  byId('registration-file').textContent = samples.harbor.name;
  byId('hash-status').textContent = 'Preparing the fingerprint…';
  window.setTimeout(() => {
    hasFingerprint = true;
    byId('hash-status').textContent = 'Fingerprint ready.';
    byId('fingerprint-empty').hidden = true;
    byId('registration-digest').textContent = samples.harbor.digest;
    byId('registration-digest').hidden = false;
    byId('sample').textContent = 'Sample selected';
    updateActions();
  }, 350);
});

byId('register-action').addEventListener('click', () => {
  const status = byId('register-status');
  if (!walletConnected) connectWallet(status, 'Review the fingerprint and continue when you’re ready.');
  else requestTransaction('register', 'harbor', status);
});

byId('registration-history').addEventListener('click', () => selectRecord('harbor'));
byId('verify-history').addEventListener('click', () => selectRecord(selectedVerification));
byId('verify-form').addEventListener('submit', verify);
byId('verify-file').addEventListener('change', resetVerification);
byId('expected').addEventListener('input', (event) => {
  event.target.removeAttribute('aria-invalid');
  byId('expected-error').hidden = true;
  if (selectedVerification) resetVerification();
});

byId('revoke-action').addEventListener('click', () => {
  if (!walletConnected) {
    connectWallet(byId('revoke-status'), 'Review the record before continuing to revocation.');
    return;
  }
  byId('revoke-file').textContent = samples[selectedRecord].name;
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
showPage(false);
renderHistory();
