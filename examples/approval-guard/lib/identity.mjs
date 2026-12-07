// 免费消息层的用户身份：一把签名私钥 + 一对加密密钥，存在本地 JSON 里。
// A free-layer user identity: one signing key plus one encryption key pair, kept in a local JSON file.
//
// 免费层不要电路、不要钱包、不付 gas。身份写成 key:0x<地址>@<节点>，
// **换节点就是换身份**——这是最常见的坑，见 README「踩坑」。
// No circuit, no wallet, no gas. An identity is key:0x<address>@<host>; changing the host makes a new identity.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fromHex, generateKeyPair, hex, newSelfIdentity, publicKeyOf, selfAuth } from '@taperelay/client';

/** 官方测试期节点。默认走 443：只放行 80/443 的网络也能连（见 README）。 */
export const DEFAULT_HOST = process.env.TAPERELAY_HOST || 'relay1.taperelay.com:443';
export const nowSec = () => Math.floor(Date.now() / 1000);

/** 漏写 key: 前缀时补上，地址统一小写。 */
export const normalizeAddress = (value) => {
  const text = String(value ?? '').trim().toLowerCase();
  return /^0x[0-9a-f]{40}@/.test(text) ? `key:${text}` : text;
};

export function loadOrCreateIdentity(file, { host = DEFAULT_HOST } = {}) {
  if (existsSync(file)) {
    const stored = JSON.parse(readFileSync(file, 'utf8'));
    const privateKey = fromHex(stored.privateKey);
    const secretKey = fromHex(stored.encryptionSecretKey);
    const keyPair = { secretKey, publicKey: publicKeyOf(secretKey) };
    const auth = selfAuth(privateKey, stored.host);
    if (auth.account !== stored.account) throw new Error(`身份文件与私钥对不上 / identity file mismatch: ${stored.account}`);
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
  try { chmodSync(file, 0o600); } catch { /* Windows */ }
  return {
    account,
    host,
    auth: selfAuth(privateKey, host),
    keyPair: { secretKey: encryption.secretKey, publicKey: encryption.publicKey },
    created: true,
    file,
  };
}

/**
 * 把自己的加密公钥挂到节点上，别人才能给你加密。
 * Publish our encryption public key so others can encrypt to us.
 * `not-admitted` 表示这台节点要准入：换一台开放注册的节点即可。
 */
export async function ensurePublishedKey(identity, { http = fetch, sdk = null } = {}) {
  const api = sdk ?? (await import('@taperelay/client'));
  try {
    const { key } = await api.fetchSelfKey(http, identity.account);
    if (hex(key) === hex(identity.keyPair.publicKey)) return 'already';
  } catch (error) {
    if (error?.code !== 'no-encryption-key') throw error;
  }
  try {
    await api.publishSelfKey(http, identity.auth, identity.keyPair.publicKey, { now: nowSec() });
  } catch (error) {
    if (error?.reason === 'not-admitted') {
      throw new Error(`节点 ${identity.host} 需要准入，换一台开放节点 / node requires admission; set TAPERELAY_HOST`);
    }
    throw error;
  }
  return 'published';
}
