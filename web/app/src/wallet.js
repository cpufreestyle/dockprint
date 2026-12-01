import { readRpc, rejected, rpc, walletAccount, walletChain } from './registration-rpc.js';

export const wallet = {
  provider: undefined, publisher: undefined, chain: undefined,
  revision: 0, chainRevision: 0, connecting: false, message: '',
};

const listeners = new Set();
export function onWalletChange(listener) {
  listeners.add(listener);
  listener();
}

function notify() {
  for (const listener of listeners) listener();
}

export async function refreshWallet() {
  const revision = ++wallet.revision;
  wallet.publisher = undefined;
  wallet.chain = undefined;
  wallet.message = 'Checking wallet…';
  notify();
  try {
    const accounts = await readRpc(wallet.provider, 'eth_accounts');
    const chain = await readRpc(wallet.provider, 'eth_chainId');
    if (revision !== wallet.revision) return;
    wallet.publisher = walletAccount(accounts);
    wallet.chain = walletChain(chain);
    wallet.message = wallet.publisher ? '' : 'Select an account in your wallet to continue.';
  } catch {
    if (revision !== wallet.revision) return;
    wallet.message = 'Could not read the wallet. Reconnect to try again.';
  }
  notify();
}

export async function connectWallet() {
  if (wallet.connecting) return;
  if (!wallet.provider) {
    const provider = window.ethereum;
    if (typeof provider?.request !== 'function' || typeof provider.on !== 'function') {
      wallet.message = 'Open Dockprint in a browser with a compatible Ethereum wallet.';
      notify();
      return;
    }
    wallet.provider = provider;
    provider.on('accountsChanged', refreshWallet);
    provider.on('chainChanged', () => {
      wallet.chainRevision++;
      void refreshWallet();
    });
    provider.on('connect', refreshWallet);
    provider.on('disconnect', () => {
      wallet.chainRevision++;
      wallet.revision++;
      wallet.publisher = undefined;
      wallet.chain = undefined;
      wallet.message = 'Wallet disconnected. Reconnect to continue.';
      notify();
    });
  }
  wallet.connecting = true;
  wallet.message = 'Approve the connection in your wallet.';
  notify();
  try {
    await rpc(wallet.provider, 'eth_requestAccounts');
    await refreshWallet();
  } catch (error) {
    wallet.message = rejected(error) ? 'Wallet connection rejected.' : 'Could not connect to the wallet.';
  } finally {
    wallet.connecting = false;
    notify();
  }
}
