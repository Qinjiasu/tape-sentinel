// 给一个用户身份发一条端到端加密的消息（免费层，不付 gas）。
// Send one end-to-end encrypted notice to a user identity over the free layer.
import { fetchSelfKey, makeSelfNotice, signSelfNotice, submitSelfNotice } from '@taperelay/client';
import { nowSec } from './identity.mjs';

/** 免费层一条消息加密后最多 4 KiB，明文大约 2,800 字节。 */
export const MAX_TEXT_BYTES = 2800;

/** 按字节截断，不切坏 UTF-8 字符。 */
export function clip(text, max = MAX_TEXT_BYTES) {
  const bytes = new TextEncoder().encode(text);
  if (bytes.length <= max) return text;
  const cut = new TextDecoder().decode(bytes.subarray(0, max - 3)).replace(/\uFFFD+$/, '');
  return `${cut}…`;
}

/** 收件人加密公钥缓存：每个地址取一次，10 分钟过期。 */
export function createKeyCache({ http = fetch, ttlSec = 600 } = {}) {
  const cache = new Map();
  return async (account) => {
    const hit = cache.get(account);
    if (hit && hit.at + ttlSec > nowSec()) return hit.key;
    const { key } = await fetchSelfKey(http, account);
    cache.set(account, { key, at: nowSec() });
    return key;
  };
}

/** 做好、签好一条消息（这一步离线也能做，只有 submit 需要节点）。 */
export async function buildNotice(identity, to, text, recipientKey, { createdAt = nowSec() } = {}) {
  const notice = makeSelfNotice({
    from: identity.account,
    to,
    message: clip(text),
    recipientKey,
    ownKey: identity.keyPair.publicKey,
    createdAt,
  });
  return signSelfNotice(identity.auth, notice);
}

/** 发出去：取对方公钥 → 加密签名 → 交给自己的节点。返回 { id, server }。 */
export async function sendText(identity, to, text, { keyOf, http = fetch } = {}) {
  const recipientKey = await (keyOf ?? createKeyCache({ http }))(to);
  const signed = await buildNotice(identity, to, text, recipientKey);
  const receipt = await submitSelfNotice(http, identity.auth, signed, { now: nowSec() });
  return { ...receipt, signed };
}
