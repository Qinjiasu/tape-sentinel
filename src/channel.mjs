// Encrypted alert channel.
//
// Real TapeRelay free messaging layer when its node is reachable (no circuit,
// no wallet, no gas); otherwise the very same end-to-end encrypted envelope is
// sealed and signed locally and kept in .data/outbox.jsonl — a fully offline
// demo of the exact bytes a subscriber would receive.
//
// 加密推送通道：连得上就用 TapeRelay 免费消息层真发；连不上就把同一套
// 端到端加密信封封好、签好，落在本地 outbox —— 离线也能验证签名、解密和防篡改。
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createHash } from 'node:crypto';

export const MAX_TEXT_BYTES = 2800;

const nowSec = () => Math.floor(Date.now() / 1000);

export const normalizeAddress = (value) => {
  const text = String(value ?? '').trim().toLowerCase();
  return /^0x[0-9a-f]{40}@/.test(text) ? `key:${text}` : text;
};

export function clip(text, max = MAX_TEXT_BYTES) {
  const bytes = new TextEncoder().encode(text);
  if (bytes.length <= max) return text;
  const cut = new TextDecoder().decode(bytes.subarray(0, max - 3)).replace(/\uFFFD+$/, '');
  return `${cut}…`;
}

const fingerprintOf = (publicKey) =>
  createHash('sha256').update(publicKey).digest('hex').slice(0, 32).replace(/(.{8})(?=.)/g, '$1 ');

const httpWithTimeout = (ms = 8000) => (url, options = {}) =>
  fetch(url, { ...options, signal: options.signal ?? AbortSignal.timeout(ms) });

/** Load (or create) a free-layer identity: signing key + encryption key pair. */
export async function loadOrCreateIdentity(sdk, file, { host, log = () => {} }) {
  const { newSelfIdentity, selfAuth, generateKeyPair, publicKeyOf, hex, fromHex } = sdk;
  if (existsSync(file)) {
    const stored = JSON.parse(readFileSync(file, 'utf8'));
    const privateKey = fromHex(stored.privateKey);
    const secretKey = fromHex(stored.encryptionSecretKey);
    const keyPair = { secretKey, publicKey: publicKeyOf(secretKey) };
    const auth = selfAuth(privateKey, stored.host);
    if (auth.account !== stored.account) throw new Error(`身份文件损坏：account 与私钥不一致 / identity file mismatch: ${stored.account}`);
    return { account: auth.account, host: stored.host, auth, keyPair, created: false, file };
  }
  const { privateKey, account } = newSelfIdentity({ host });
  const encryption = generateKeyPair();
  const stored = {
    account,
    host,
    privateKey: hex(privateKey),
    encryptionSecretKey: hex(encryption.secretKey),
    createdAt: nowSec(),
  };
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(stored, null, 2)}\n`, { mode: 0o600 });
  try {
    chmodSync(file, 0o600);
  } catch {
    /* Windows */
  }
  log(`🔑 新身份已保存 / new identity saved: ${file}（备份好，丢了身份就没了）`);
  return {
    account,
    host,
    auth: selfAuth(privateKey, host),
    keyPair: { secretKey: encryption.secretKey, publicKey: encryption.publicKey },
    created: true,
    file,
  };
}

export async function createChannel({ dataDir, mode = 'auto', host, subscribers = [], log = () => {} }) {
  let sdk = null;
  let sdkError = null;
  try {
    sdk = await import('@taperelay/client');
  } catch (error) {
    sdkError = error;
    log(`⚠️  @taperelay/client 加载失败，加密推送不可用: ${httpMessage(error)}`);
  }

  const state = {
    requested: mode,
    mode: sdk ? mode : 'unavailable',
    host,
    reachable: null,
    checkedAt: null,
    reason: null,
    sdkError: sdkError ? httpMessage(sdkError) : null,
    lastSend: null,
    sends: 0,
  };

  if (!sdk) {
    return {
      status: () => ({ ...state, sdk: null }),
      send: async () => {
        throw new Error('@taperelay/client 不可用 / SDK unavailable');
      },
      init: async () => state,
      recent: () => [],
    };
  }

  const http = httpWithTimeout(8000);
  const identity = await loadOrCreateIdentity(sdk, join(dataDir, 'sentinel-identity.json'), { host, log });
  const recipient = await loadOrCreateIdentity(sdk, join(dataDir, 'subscriber-identity.json'), { host, log });
  const outboxFile = join(dataDir, 'outbox.jsonl');
  mkdirSync(dataDir, { recursive: true });

  state.account = identity.account;
  state.host = identity.host;
  state.fingerprint = fingerprintOf(identity.keyPair.publicKey);
  state.publicKey = Buffer.from(identity.keyPair.publicKey).toString('hex');
  state.recipient = { account: recipient.account, fingerprint: fingerprintOf(recipient.keyPair.publicKey) };
  const configured = subscribers.map(normalizeAddress).filter((s) => s && s !== identity.account);
  state.subscribers = configured;

  /** Publish our encryption key and check the node: works only when 4246 is reachable. */
  async function probe() {
    const { fetchSelfKey, publishSelfKey } = sdk;
    try {
      const result = await fetchSelfKey(http, identity.account);
      state.reachable = Buffer.from(result.key).equals(Buffer.from(identity.keyPair.publicKey));
      state.reason = state.reachable ? null : 'key-mismatch';
      return state.reachable;
    } catch (error) {
      if (error?.code === 'no-encryption-key') {
        try {
          await publishSelfKey(http, identity.auth, identity.keyPair.publicKey, { now: nowSec() });
          state.reachable = true;
          state.reason = null;
          return true;
        } catch (publishError) {
          state.reachable = false;
          state.reason = httpMessage(publishError);
          return false;
        }
      }
      state.reachable = false;
      state.reason = httpMessage(error);
      return false;
    }
  }

  async function init() {
    state.checkedAt = Date.now();
    if (!sdk) return state;
    const ok = await probe();
    if (mode === 'taperelay') {
      state.mode = ok ? 'taperelay' : 'local';
      if (!ok) log(`⚠️  TapeRelay 节点不可达（${state.reason}），加密信封会留在本地 outbox`);
    } else if (mode === 'local') {
      state.mode = 'local';
      log('🔒 本地加密模式 / local envelope mode：真实 TapeRelay 信封，只在本地封存');
    } else {
      state.mode = ok ? 'taperelay' : 'local';
      log(ok ? '📡 TapeRelay 免费消息层已连通 / relay reachable' : `🔒 节点不可达（${state.reason}），自动切到本地加密模式`);
    }
    return state;
  }

  /** Seal one notice to one recipient identity. */
  async function seal(toAccount, text) {
    const { makeSelfNotice, signSelfNotice, fetchSelfKey } = sdk;
    let recipientKey;
    if (toAccount === recipient.account) recipientKey = recipient.keyPair.publicKey;
    else recipientKey = (await fetchSelfKey(http, toAccount)).key;
    const notice = makeSelfNotice({
      from: identity.account,
      to: toAccount,
      message: clip(text),
      recipientKey,
      ownKey: identity.keyPair.publicKey,
      createdAt: nowSec(),
    });
    const signed = await signSelfNotice(identity.auth, notice);
    return signed;
  }

  /** Send an alert to every recipient; returns a receipt with proof data. */
  async function send(text, { meta = null } = {}) {
    const started = Date.now();
    const relayTargets = state.mode === 'taperelay' && configured.length > 0;
    const targets = relayTargets ? configured : [recipient.account];

    const deliveries = [];
    for (const to of targets) {
      try {
        const signed = await seal(to, text);
        let transport = 'local';
        let relay = null;
        let error = null;
        if (relayTargets) {
          try {
            relay = await sdk.submitSelfNotice(http, identity.auth, signed, { now: nowSec() });
            transport = 'relay';
          } catch (submitError) {
            error = httpMessage(submitError);
            transport = 'local-fallback';
            state.reason = error;
          }
        }
        deliveries.push({ to, id: signed.id, transport, relay, error, body: signed.body });
      } catch (error) {
        deliveries.push({ to, id: null, transport: 'failed', error: httpMessage(error), body: null });
      }
    }

    const primary = deliveries[0] ?? null;
    const receipt = {
      id: primary?.id ?? null,
      from: identity.account,
      createdAt: nowSec(),
      bytes: Buffer.byteLength(text),
      plaintextBytes: Buffer.byteLength(text),
      mode: state.mode,
      deliveries: deliveries.map(({ body, ...rest }) => rest),
      meta,
    };

    if (primary?.body) {
      const item = { id: primary.id, ...JSON.parse(primary.body) };
      const envelope = Buffer.from(primary.body, 'utf8');
      receipt.envelope = {
        base64: envelope.toString('base64'),
        sha256: createHash('sha256').update(envelope).digest('hex'),
        bytes: envelope.length,
      };
      const verification = sdk.verifySelfNotice(item);
      const opened = sdk.openSelfNotice(item, recipient.keyPair, { me: recipient.account });
      const tampered = structuredClone(item);
      tampered.notice.createdAt += 1;
      receipt.verification = {
        signature: verification.ok,
        addressedToRecipient: item.notice?.to === recipient.account,
        decrypts: opened.ok,
        text: opened.ok ? opened.text : null,
        tamperDetected: !sdk.verifySelfNotice(tampered).ok,
      };
      const record = {
        id: primary.id,
        createdAt: receipt.createdAt,
        from: identity.account,
        to: primary.to,
        bytes: receipt.bytes,
        mode: state.mode,
        transport: primary.transport,
        sealed: receipt.envelope.sha256,
        meta,
        body: primary.body,
      };
      appendFileSync(outboxFile, `${JSON.stringify(record)}\n`);
      state.lastSend = { id: primary.id, at: Date.now(), transport: primary.transport, ms: Date.now() - started };
      state.sends += 1;
    }

    return receipt;
  }

  function recent(limit = 10) {
    if (!existsSync(outboxFile)) return [];
    const lines = readFileSync(outboxFile, 'utf8').split('\n').filter(Boolean).slice(-limit).reverse();
    return lines.map((line) => {
      try {
        const { body, ...rest } = JSON.parse(line);
        return rest;
      } catch {
        return null;
      }
    }).filter(Boolean);
  }

  /** Re-open the newest stored envelope (used by /api/channel/verify if needed). */
  function openLatest() {
    if (!existsSync(outboxFile)) return null;
    const lines = readFileSync(outboxFile, 'utf8').split('\n').filter(Boolean);
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      try {
        const record = JSON.parse(lines[i]);
        const item = { id: record.id, ...JSON.parse(record.body) };
        return sdk.openSelfNotice(item, recipient.keyPair, { me: recipient.account });
      } catch {
        /* keep looking */
      }
    }
    return null;
  }

  function status() {
    return {
      ...state,
      sdk: sdk ? 'loaded' : null,
      outboxCount: recent(1000).length,
      store: { recipient: state.recipient, outbox: outboxFile },
    };
  }

  return { init, send, status, recent, openLatest, identity, recipient, sdk };
}

function httpMessage(error) {
  if (!error) return 'unknown';
  const message = error.message ?? String(error);
  const cause = error.cause?.code ?? error.cause?.message;
  return cause ? `${message} (${cause})` : message;
}
