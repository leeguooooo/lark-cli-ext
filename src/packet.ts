import { ld, vint, varint, str, toBytes, decodeFields } from "./wire.ts";

// improto.Packet { sid=1 string; payloadType=2 int32; cmd=3 int32; status=4 uint32; payload=5 bytes; cid=6 string }
const PB2 = 1; // PayloadType.PB2

export function rid(n = 16): string {
  let h = ""; for (let i = 0; i < n; i++) h += "0123456789abcdef"[(Math.random() * 16) | 0];
  return h;
}
export function uuid(): string {
  const g = globalThis as any;
  if (g.crypto?.randomUUID) return g.crypto.randomUUID();
  return `${rid(8)}-${rid(4)}-${rid(4)}-${rid(4)}-${rid(12)}`;
}

export function encodePacket(cmd: number, payload: number[], cid: string): Uint8Array {
  return toBytes([...vint(2, PB2), ...vint(3, cmd), ...ld(5, payload), ...ld(6, str(cid))]);
}

export interface PacketResp { status: number; payload: Uint8Array | null; }
export function decodePacket(buf: Uint8Array): PacketResp {
  let status = 0; let payload: Uint8Array | null = null;
  for (const f of decodeFields(buf)) {
    if (f.no === 4 && f.wt === 0) status = Number(f.v);
    if (f.no === 5 && f.wt === 2 && f.bytes) payload = f.bytes;
  }
  return { status, payload };
}

// ---- requests ----
// PutMessageRequest cmd 5: type=1(TEXT=4) content=2 chatId=3 rootId=4 parentId=5 cid=6 isNotified=7 version=9
// Content.richText = field 14; RichText{elementIds=1, innerText=2, elements=3}
// RichTextElements.dictionary = map field 1 (key=1,val=2); RichTextElement{tag=1(TEXT=1), property=3(TextProperty bytes)}
export function buildPutMessage(text: string, numericChatId: string, reply?: { rootId: string; parentId: string }, cid: string = uuid()): { payload: number[]; cid: string } {
  const eid = rid();
  const textProp = ld(1, str(text));                 // TextProperty{content=1}
  const element = [...vint(1, 1), ...ld(3, textProp)]; // RichTextElement{tag=TEXT, property}
  const mapEntry = [...ld(1, str(eid)), ...ld(2, element)];
  const richText = [...ld(1, str(eid)), ...ld(2, str(text)), ...ld(3, ld(1, mapEntry))];
  const content = ld(14, richText);          // Content { richText = field 14 }
  const payload = [...vint(1, 4), ...ld(2, content), ...ld(3, str(numericChatId)), // PutMessageRequest { content = field 2 }
    ...(reply ? [...ld(4, str(reply.rootId)), ...ld(5, str(reply.parentId))] : []),
    ...ld(6, str(cid)), ...vint(7, 1), ...vint(9, 1)];
  return { payload, cid };
}

// PatchGroupChatRequest cmd 72: dissolve a group. chatId=1 (int64 varint), isDissolved=18 (bool),
// updateFields=231 (repeated enum PatchGroupChatRequest.UpdateFields; IS_DISSOLVED=16). No inner cid (Packet cid = X-Request-Id).
export function buildDisband(numericChatId: string): number[] {
  return [
    ...varint((1 << 3) | 0), ...varint(BigInt(numericChatId)), // field 1 chatId (int64)
    ...vint(18, 1),                                            // field 18 isDissolved = true
    ...varint((231 << 3) | 0), 16,                             // field 231 updateFields = IS_DISSOLVED(16)
  ];
}

// PutChatRequest cmd 13: type=1 (P2P=1, GROUP=2) userIds/chatterIds; groupName=3; chatterIds=6; isCrossTenant=12; cid=16
export function buildCreateP2P(userId: string): number[] {
  return [...vint(1, 1), ...ld(6, str(userId))];
}
export function buildCreateGroup(name: string, userIds: string[], crossTenant = true): number[] {
  const parts = [...vint(1, 2), ...ld(3, str(name))];
  for (const u of userIds) parts.push(...ld(6, str(u)));
  if (crossTenant) parts.push(...vint(12, 1));
  parts.push(...ld(16, str(uuid())));
  return parts;
}

// UniversalSearchRequest cmd 11021 — search people/groups by name; returns numeric ids.
// header(1){ searchSession=1, sessionSeqId=2, query=3, searchContext=5, locale=6, pageSize=11 }
// searchContext{ tagName=1, entityItems=2 (EntityItem{type=1}), commonFilter=3{includeOuterTenant=1}, sourceKey=5 }
export function buildSearch(query: string, pageSize = 10): number[] {
  const item = (type: number, crypto = false) => {
    const p = [...vint(1, type)];
    if (type === 3 || type === 4) p.push(...ld(2, ld(2, crypto ? [...vint(4, 1)] : [])));
    return p;
  };
  const ctx = [...ld(1, str("SMART_SEARCH")), ...ld(2, item(1)), ...ld(2, item(4, true)), ...ld(2, item(3)),
    ...ld(3, [...vint(1, 1)]), ...ld(5, str("messenger"))];
  const header = [...ld(1, str(uuid())), ...vint(2, 1), ...ld(3, str(query)), ...ld(5, ctx), ...ld(6, str("zh_CN")), ...vint(11, pageSize)];
  return [...ld(1, header)];
}

export interface SearchHit { id: string; type: number; title: string; }
// 1=USER 2=BOT 3=GROUP_CHAT 4=CRYPTO_P2P_CHAT
export function parseSearch(payload: Uint8Array | null): SearchHit[] {
  if (!payload) return [];
  const td = new TextDecoder();
  const out: SearchHit[] = [];
  for (const f of decodeFields(payload)) {
    if (f.no === 2 && f.wt === 2 && f.bytes) {
      let id = "", type = 0, title = "";
      for (const g of decodeFields(f.bytes)) {
        if (g.no === 1 && g.bytes) id = td.decode(g.bytes);
        else if (g.no === 2 && g.wt === 0) type = Number(g.v);
        else if (g.no === 3 && g.bytes) title = td.decode(g.bytes).replace(/<[^>]+>/g, "");
      }
      if (id) out.push({ id, type, title });
    }
  }
  return out;
}

// PutChatResponse { chat=1 }  Chat { id=1 (numeric) }
export function firstNumericId(payload: Uint8Array | null): string | null {
  if (!payload) return null;
  for (const f of decodeFields(payload)) {
    if (f.wt === 2 && f.bytes) {
      for (const g of decodeFields(f.bytes)) {
        if (g.no === 1 && g.wt === 2 && g.bytes) {
          const s = new TextDecoder().decode(g.bytes);
          if (/^\d{16,20}$/.test(s)) return s;
        }
      }
    }
  }
  return null;
}
