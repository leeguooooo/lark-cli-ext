import { readLarkCookies } from "./cookies.ts";
import { callGateway } from "./gateway.ts";
import { findRealLarkCli, runLarkCli } from "./larkcli.ts";
import { buildPutMessage, buildCreateP2P, buildCreateGroup, buildDisband, buildSearch, parseSearch, firstNumericId, type SearchHit } from "./packet.ts";
import { getCached, putCached } from "./config.ts";

// The gateway works in INTERNAL NUMERIC ids, not open ids (oc_/ou_). The one reliable bridge is
// search-by-name (cmd 11021), which returns numeric user/group ids. ou_ does NOT work: cmd 13 with
// an ou_ opens a phantom thread, and create-group with an ou_ silently drops the member.

export async function search(query: string, cookie: string): Promise<SearchHit[]> {
  const r = await callGateway(11021, "5.7.0", buildSearch(query), { cookie });
  return parseSearch(r.payload);
}

/** Resolve a person (by display name) to their internal numeric user id. Throws on 0 / ambiguous matches. */
export async function resolveUserByName(name: string, cookie: string): Promise<string> {
  const key = "name:" + name;
  const cached = getCached(key);
  if (cached) return cached;
  const users = (await search(name, cookie)).filter((h) => h.type === 1);
  const exact = users.filter((u) => u.title.trim() === name.trim());
  const pick = exact.length ? exact : users;
  if (pick.length === 0) throw new Error("搜不到叫「" + name + "」的人");
  if (pick.length > 1) throw new Error("「" + name + "」匹配到多个人（" + pick.map((u) => u.title).join("、") + "），请用更精确的名字或直接给数字ID");
  putCached(key, pick[0].id);
  return pick[0].id;
}

/** Resolve a group by name to its numeric chat id (exact-title preferred). */
export async function resolveGroupByName(name: string, cookie: string): Promise<string> {
  const groups = (await search(name, cookie)).filter((h) => h.type === 3 || h.type === 4);
  const exact = groups.filter((g) => g.title.trim() === name.trim());
  const pick = exact.length ? exact : groups;
  if (pick.length === 0) throw new Error("搜不到叫「" + name + "」的群");
  if (pick.length > 1) throw new Error("「" + name + "」匹配到多个群，请用更精确的名字或直接给数字ID");
  return pick[0].id;
}

/** numeric user id -> canonical p2p chat numeric id (cmd 13 with the NUMERIC user id). */
export async function p2pChatForUser(numericUserId: string, cookie: string): Promise<string> {
  const key = "p2p:" + numericUserId;
  const cached = getCached(key);
  if (cached) return cached;
  const r = await callGateway(13, "5.7.0", buildCreateP2P(numericUserId), { cookie });
  const id = firstNumericId(r.payload);
  if (!id) throw new Error("无法解析单聊数字 ID（cmd13 status=" + r.status + "）");
  putCached(key, id);
  return id;
}

export interface SendResult { numericChatId: string; messageId: string | null; status: number; }

export async function sendText(numericChatId: string, text: string, cookie: string, reply?: { rootId: string; parentId: string }): Promise<SendResult> {
  const { payload, cid } = buildPutMessage(text, numericChatId, reply);
  const r = await callGateway(5, "5.7.0", payload, { cookie }, cid);
  if (r.status !== 0) throw new Error("网关发送失败 status=" + r.status);
  return { numericChatId, messageId: firstNumericId(r.payload), status: r.status };
}

export async function createGroup(name: string, numericUserIds: string[], cookie: string): Promise<string> {
  const r = await callGateway(13, "5.7.0", buildCreateGroup(name, numericUserIds), { cookie });
  const id = firstNumericId(r.payload);
  if (!id) throw new Error("建群失败（cmd13 status=" + r.status + "）");
  return id;
}

/** Create a group, resolving member display names to numeric user ids first. */
export async function createGroupByNames(name: string, memberNames: string[], cookie: string): Promise<{ numericChatId: string; members: { name: string; numeric: string }[] }> {
  const members = [];
  for (const n of memberNames) members.push({ name: n, numeric: await resolveUserByName(n, cookie) });
  const numericChatId = await createGroup(name, members.map((m) => m.numeric), cookie);
  return { numericChatId, members };
}

export function getCookie(): string { return readLarkCookies().header; }

/** oc_ chat info via the REAL lark-cli (im chats get). null if unavailable. */
export async function chatInfoByOc(oc: string, as = "user", selfDir?: string): Promise<{ name: string; mode: string; external: boolean } | null> {
  const real = findRealLarkCli(selfDir);
  if (!real) return null;
  const r = await runLarkCli(real, ["im", "chats", "get", "--as", as, "--chat-id", oc, "--format", "json"]);
  try { const j = JSON.parse(r.stdout || r.stderr); if (j?.ok && j?.data?.name) return { name: j.data.name, mode: j.data.chat_mode ?? "group", external: !!j.data.external }; } catch {}
  return null;
}

/** Resolve a chat reference (internal numeric id, or an oc_ open id) to the numeric chat id. */
export async function resolveChat(ref: string, cookie: string, as = "user", selfDir?: string): Promise<string> {
  if (/^\d{16,20}$/.test(ref)) return ref;
  if (ref.startsWith("oc_")) {
    const info = await chatInfoByOc(ref, as, selfDir);
    if (!info) throw new Error("查不到会话 " + ref + "（lark-cli im chats get 失败）");
    if (info.mode === "p2p") throw new Error("这是单聊；对外部个人请用 send-person --name");
    return resolveGroupByName(info.name, cookie);
  }
  throw new Error("无法识别的会话引用：" + ref + "（要内部数字ID或 oc_ 开头的ID）");
}

/** Send to a chat given by numeric id OR oc_ open id (resolves oc_ -> numeric). */
export async function sendToChat(ref: string, text: string, cookie: string, as = "user", selfDir?: string): Promise<SendResult> {
  const numeric = await resolveChat(ref, cookie, as, selfDir);
  return sendText(numeric, text, cookie);
}

/** Dissolve (disband) a group chat by its numeric chat id. cmd 72 PatchGroupChatRequest{isDissolved:true}. */
export async function disbandGroup(numericChatId: string, cookie: string): Promise<{ numericChatId: string; status: number }> {
  const r = await callGateway(72, "5.7.0", buildDisband(numericChatId), { cookie });
  if (r.status !== 0) throw new Error("解散群失败（cmd72 status=" + r.status + "，可能不是群主或非群聊）");
  return { numericChatId, status: r.status };
}

/** Resolve an oc_/numeric group ref, then disband it (groups only; p2p throws via resolveChat). */
export async function disbandChat(ref: string, cookie: string, as = "user", selfDir?: string): Promise<{ numericChatId: string; status: number }> {
  const numericChatId = await resolveChat(ref, cookie, as, selfDir);
  return disbandGroup(numericChatId, cookie);
}
