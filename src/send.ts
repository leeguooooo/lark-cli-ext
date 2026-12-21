import { readLarkCookies } from "./cookies.ts";
import { callGateway } from "./gateway.ts";
import { findRealLarkCli, runLarkCli } from "./larkcli.ts";
import { buildPutMessage, buildCreateP2P, buildCreateGroup, buildDisband, buildSearch, parseSearch, firstNumericId, parseChatMessages, type SearchHit, type Segment, type PutOpts, type GwMessage } from "./packet.ts";
import { ld, vint, str, decodeFields } from "./wire.ts";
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

export async function sendText(numericChatId: string, text: string | Segment[], cookie: string, reply?: PutOpts): Promise<SendResult> {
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
export async function sendToChat(ref: string, text: string | Segment[], cookie: string, as = "user", selfDir?: string, reply?: PutOpts): Promise<SendResult> {
  const numeric = await resolveChat(ref, cookie, as, selfDir);
  return sendText(numeric, text, cookie, reply);
}

// ---------------------------------------------------------------------------------------------
// @ mentions
// ---------------------------------------------------------------------------------------------

export interface Member { id: string; name: string; }

/** Members of a chat with their NUMERIC user ids (cmd 44 PullChatChattersRequest{chatId=1, needChatters=2, offset=4, limit=5}). */
export async function chatMembers(numericChatId: string, cookie: string): Promise<Member[]> {
  const out: Member[] = []; const td = new TextDecoder();
  let offset = "";
  for (let page = 0; page < 20; page++) {
    const req = [...ld(1, str(numericChatId)), ...vint(2, 1), ...(offset ? ld(4, str(offset)) : []), ...vint(5, 100)];
    const r = await callGateway(44, "5.7.0", req, { cookie });
    if (r.status !== 0 || !r.payload) break;
    let next = "";
    for (const f of decodeFields(r.payload)) {
      if (f.no === 1 && f.bytes) {                        // chatters map<string, Chatter{id=1,name=2}>
        const v = decodeFields(f.bytes).find((g) => g.no === 2 && g.bytes);
        if (!v?.bytes) continue;
        let id = "", name = "";
        for (const g of decodeFields(v.bytes)) { if (g.no === 1 && g.bytes) id = td.decode(g.bytes); else if (g.no === 2 && g.bytes) name = td.decode(g.bytes); }
        if (id && !out.some((m) => m.id === id)) out.push({ id, name });
      } else if (f.no === 9 && f.bytes) next = td.decode(f.bytes);  // nextOffset
    }
    if (!next || next === offset) break;
    offset = next;
  }
  return out;
}

/** ou_ open id -> display name (open API via the real lark-cli: chat members first, then contact). */
async function nameForOpenId(ou: string, chatOc: string | undefined, as: string, selfDir?: string): Promise<string | null> {
  const real = findRealLarkCli(selfDir);
  if (!real) return null;
  if (chatOc) {
    const r = await runLarkCli(real, ["im", "chat.members", "get", "--as", as, "--chat-id", chatOc, "--member-id-type", "open_id", "--page-all", "--format", "json"]);
    try {
      const j = JSON.parse(r.stdout || r.stderr);
      const items = j?.data?.items ?? j?.data?.members ?? [];
      const hit = items.find((m: any) => m?.member_id === ou);
      if (hit?.name) return hit.name;
    } catch {}
  }
  const r = await runLarkCli(real, ["contact", "+get-user", "--as", as, "--user-id", ou, "--format", "json"]);
  try { const j = JSON.parse(r.stdout || r.stderr); const n = j?.data?.user?.name; if (n) return n; } catch {}
  return null;
}

export interface MentionCtx { cookie: string; numericChatId: string; chatOc?: string; as?: string; selfDir?: string; members?: Member[]; }

async function members(ctx: MentionCtx): Promise<Member[]> {
  if (!ctx.members) { try { ctx.members = await chatMembers(ctx.numericChatId, ctx.cookie); } catch { ctx.members = []; } }
  return ctx.members;
}

/**
 * Resolve a mention reference to { numeric user id, display name }.
 *   numeric id (16-20 digits) | ou_ open id | display name   (optionally "ref:显示名" to force the shown name)
 * Names are matched against the chat's own member list first (exact), then fall back to global search.
 */
export async function resolveMention(refIn: string, ctx: MentionCtx, hintName?: string): Promise<{ userId: string; name: string }> {
  let ref = refIn.trim().replace(/^@/, ""); let forced = hintName?.trim().replace(/^@/, "") || "";
  const colon = ref.match(/^(\d{16,20}|ou_[\w-]+):(.+)$/);
  if (colon) { ref = colon[1]; forced = colon[2].trim(); }
  const mem = await members(ctx);
  if (/^\d{16,20}$/.test(ref)) {
    return { userId: ref, name: forced || mem.find((m) => m.id === ref)?.name || ref };
  }
  let name = ref;
  if (ref.startsWith("ou_")) {
    const n = await nameForOpenId(ref, ctx.chatOc, ctx.as ?? "user", ctx.selfDir) ?? forced;
    if (!n) throw new Error("无法把 " + ref + " 解析成名字（不在群成员里、通讯录也查不到）；请改用 --mention <名字> 或数字ID");
    name = n;
  }
  const exact = mem.filter((m) => m.name.trim() === name.trim());
  if (exact.length === 1) return { userId: exact[0].id, name: forced || exact[0].name };
  if (exact.length > 1) throw new Error("群里有多个人叫「" + name + "」，请用数字ID：" + exact.map((m) => m.id).join(", "));
  const id = await resolveUserByName(name, ctx.cookie);
  return { userId: id, name: forced || name };
}

const AT_TAG = /<at\s+(?:user_id|open_id|id)\s*=\s*["']([^"']+)["']\s*>([^<]*)<\/at>/g;

/**
 * Build message segments: inline <at user_id="ou_…|数字ID">名字</at> tags become real @s in place;
 * each --mention ref becomes an @ at the place "@名字" appears in the text, or is prepended if not written.
 */
export async function buildSegments(text: string, mentionRefs: string[], ctx: MentionCtx): Promise<{ segments: Segment[]; mentions: { userId: string; name: string }[] }> {
  const mentions: { userId: string; name: string }[] = [];
  const add = (m: { userId: string; name: string }) => { if (!mentions.some((x) => x.userId === m.userId)) mentions.push(m); return m; };

  // 1) inline <at> tags
  let segs: Segment[] = [];
  let last = 0;
  for (const m of text.matchAll(AT_TAG)) {
    if (m.index! > last) segs.push({ kind: "text", text: text.slice(last, m.index) });
    const ref = m[1]; const shown = m[2].trim().replace(/^@/, "");
    if (ref === "all") { segs.push({ kind: "text", text: "@" + (shown || "所有人") }); }
    else {
      const r = add(await resolveMention(ref, ctx, shown || undefined));
      segs.push({ kind: "at", userId: r.userId, name: r.name });
    }
    last = m.index! + m[0].length;
  }
  if (last < text.length) segs.push({ kind: "text", text: text.slice(last) });

  // 2) --mention refs
  const lead: Segment[] = [];
  for (const ref of mentionRefs) {
    const r = await resolveMention(ref, ctx);
    if (mentions.some((x) => x.userId === r.userId)) continue;
    add(r);
    const needle = "@" + r.name; let placed = false;
    const next: Segment[] = [];
    for (const s of segs) {
      if (s.kind !== "text" || !s.text.includes(needle)) { next.push(s); continue; }
      const parts = s.text.split(needle);
      parts.forEach((p, i) => { if (p) next.push({ kind: "text", text: p }); if (i < parts.length - 1) next.push({ kind: "at", userId: r.userId, name: r.name }); });
      placed = true;
    }
    segs = next;
    if (!placed) lead.push({ kind: "at", userId: r.userId, name: r.name }, { kind: "text", text: " " });
  }
  return { segments: [...lead, ...segs], mentions };
}

// ---------------------------------------------------------------------------------------------
// replies: om_ -> internal numeric message id
// ---------------------------------------------------------------------------------------------

/** Messages at the given chat positions (cmd 43 PullMessagesByPositionsRequest{chatId=1, positions=2}). */
export async function messagesAtPositions(numericChatId: string, positions: number[], cookie: string): Promise<GwMessage[]> {
  const req = [...ld(1, str(numericChatId))];
  for (const p of positions) req.push(...vint(2, p));
  const r = await callGateway(43, "5.7.0", req, { cookie });
  if (r.status !== 0) throw new Error("拉消息失败（cmd43 status=" + r.status + "）");
  return parseChatMessages(r.payload);
}

/** om_ -> { chat oc_, position } via the real lark-cli (im +messages-mget). */
async function openMessageInfo(om: string, as: string, selfDir?: string): Promise<{ chatOc: string; position: number | null; rootOm?: string }> {
  const real = findRealLarkCli(selfDir);
  if (!real) throw new Error("找不到真正的 lark-cli，无法把 " + om + " 换成内部ID；请改用 --root/--parent 数字ID");
  const r = await runLarkCli(real, ["im", "+messages-mget", "--as", as, "--message-ids", om, "--format", "json"]);
  let msg: any;
  try { msg = JSON.parse(r.stdout || r.stderr)?.data?.messages?.[0]; } catch {}
  if (!msg?.chat_id) throw new Error("查不到消息 " + om + "（lark-cli im +messages-mget 失败：" + (r.stdout || r.stderr).slice(0, 200) + "）");
  const pos = msg.message_position != null && msg.message_position !== "" ? Number(msg.message_position) : null;
  return { chatOc: msg.chat_id, position: Number.isFinite(pos) ? pos : null, rootOm: msg.root_id || msg.thread_id || undefined };
}

export interface ReplyTarget extends PutOpts { rootId: string; parentId: string; numericChatId: string; chatOc?: string; }

/**
 * Resolve the message being replied to. ref = om_ (open message id) or an internal numeric message id.
 * For om_ the chat is taken from the message itself (and must match --chat if both are given).
 * rootId is the thread root (the target's own root if the target is itself a reply).
 */
export async function resolveReply(ref: string, chatRef: string | undefined, cookie: string, as = "user", selfDir?: string): Promise<ReplyTarget> {
  if (/^\d{16,20}$/.test(ref)) {
    if (!chatRef) throw new Error("--reply-to 用数字消息ID时需要同时给 --chat");
    const numericChatId = await resolveChat(chatRef, cookie, as, selfDir);
    return { numericChatId, rootId: ref, parentId: ref };
  }
  if (!ref.startsWith("om_")) throw new Error("无法识别的消息引用：" + ref + "（要 om_ 开头的ID或内部数字ID）");
  const info = await openMessageInfo(ref, as, selfDir);
  if (chatRef && chatRef.startsWith("oc_") && chatRef !== info.chatOc) throw new Error("消息 " + ref + " 不在 " + chatRef + " 里（它在 " + info.chatOc + "）");
  const numericChatId = chatRef && /^\d{16,20}$/.test(chatRef) ? chatRef : await resolveChat(info.chatOc, cookie, as, selfDir);
  if (info.position == null) throw new Error("消息 " + ref + " 没有会话位置（可能是话题内回复）；请改用 --root/--parent 数字ID");
  const hit = (await messagesAtPositions(numericChatId, [info.position], cookie)).find((m) => m.position === info.position);
  if (!hit) throw new Error("在会话 " + numericChatId + " 的位置 " + info.position + " 找不到消息（--chat 可能和这条消息不是同一个会话）");
  return { numericChatId, chatOc: info.chatOc, rootId: hit.rootId || hit.id, parentId: hit.id };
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
