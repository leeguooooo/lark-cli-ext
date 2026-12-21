import { Database } from "bun:sqlite";
import { pbkdf2Sync, createDecipheriv } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { existsSync } from "node:fs";
import { Glob } from "bun";
import { COOKIE_DOMAIN, configuredBrand, setActiveBrand, type Brand } from "./brand.ts";

// Chrome on macOS: cookie values are "v10" + AES-128-CBC(PBKDF2-SHA1(keychainPassword, "saltysalt", 1003, 16), iv=16 spaces).
const SALT = Buffer.from("saltysalt");
const IV = Buffer.alloc(16, 0x20);

export interface CookieResult { header: string; names: string[]; profile: string; brand: Brand; }

function chromeKey(): Buffer {
  // "Chrome Safe Storage" generic password. Reads the macOS keychain (may prompt once; user clicks Allow).
  const out = Bun.spawnSync(["security", "find-generic-password", "-wa", "Chrome"]);
  if (out.exitCode !== 0) {
    throw new Error("无法读取钥匙串里的 Chrome 密钥（Chrome Safe Storage）。第一次使用会弹出授权框，请点「允许」。");
  }
  const pw = out.stdout.toString().trim();
  return pbkdf2Sync(pw, SALT, 1003, 16, "sha1");
}

function decrypt(enc: Uint8Array, key: Buffer): string | null {
  if (enc.length < 3 || enc[0] !== 0x76 || enc[1] !== 0x31 || enc[2] !== 0x30) return null; // not "v10"
  const data = Buffer.from(enc.subarray(3));
  try {
    const d = createDecipheriv("aes-128-cbc", key, IV);
    d.setAutoPadding(false);
    let out = Buffer.concat([d.update(data), d.final()]);
    const pad = out[out.length - 1];
    if (pad > 0 && pad <= 16) out = out.subarray(0, out.length - pad);
    // Chrome 130+ prepends 32 bytes of sha256(host_key) to every v10 value; older builds do not.
    // A cookie value is printable ASCII, so pick whichever form (raw / minus-32-bytes) has a clean head.
    const allPrintable = (b: Buffer) => { for (let i = 0; i < b.length; i++) { const c = b[i]; if (c < 0x20 || c > 0x7e) return false; } return true; };
    if (!allPrintable(out) && out.length > 32 && allPrintable(out.subarray(32))) out = out.subarray(32);
    // Drop any value that still isn't a clean cookie octet string (empty analytics cookies decrypt to junk);
    // the gateway never needs those, and a bad byte would make the whole Cookie header invalid.
    if (!allPrintable(out)) return null;
    return out.toString("utf8");
  } catch { return null; }
}

function profilePaths(): string[] {
  const base = join(homedir(), "Library", "Application Support", "Google", "Chrome");
  const found: string[] = [];
  for (const p of new Glob("*/Cookies").scanSync({ cwd: base, onlyFiles: true })) found.push(join(base, p));
  return found;
}

/** Returns the Cookie header of the Lark (larksuite.com) or Feishu (feishu.cn) web login, picking the profile
 *  with the most relevant cookies. The brand is LARK_EXT_BRAND / lark-cli's, else whichever domain is logged in
 *  (Lark first on a tie). The gateway then follows the brand the cookies came from. */
export function readLarkCookies(brand: Brand | null = configuredBrand()): CookieResult {
  if (process.platform !== "darwin") throw new Error("目前只支持 macOS 读取 Chrome 登录态。");
  const key = chromeKey();
  let best: CookieResult | null = null;
  let bestScore = -1;
  const want = new Set(["session", "sl_session", "swp_csrf_token", "passport_web_did"]);
  const brands: Brand[] = brand ? [brand] : ["lark", "feishu"];
  for (const ck of profilePaths()) for (const b of brands) {
    if (!existsSync(ck)) continue;
    const domainLike = COOKIE_DOMAIN[b];
    let db: Database | null = null;
    try {
      db = new Database(ck, { readonly: true });
      const rows = db.query("SELECT name, encrypted_value FROM cookies WHERE host_key LIKE ?")
        .all("%" + domainLike) as { name: string; encrypted_value: Uint8Array }[];
      const pairs = new Map<string, string>();
      for (const r of rows) { if (pairs.has(r.name)) continue; const v = decrypt(r.encrypted_value, key); if (v != null) pairs.set(r.name, v); }
      const score = [...want].filter((n) => pairs.has(n)).length * 1000 + pairs.size;
      if (score > bestScore && pairs.has("session")) {
        bestScore = score;
        best = {
          header: [...pairs].map(([k, v]) => k + "=" + v).join("; "),
          names: [...pairs.keys()].filter((n) => want.has(n)).sort(),
          profile: ck.split("/Chrome/")[1].replace("/Cookies", ""),
          brand: b,
        };
      }
    } catch { /* locked/missing profile: skip */ }
    finally { db?.close(); }
  }
  if (!best) {
    const where = brand === "feishu" ? "飞书（feishu.cn）" : brand === "lark" ? "Lark（larksuite.com）" : "飞书（feishu.cn）或 Lark（larksuite.com）";
    throw new Error("在 Chrome 里没找到" + where + "的登录 session。请先在 Chrome 里登录网页版；品牌不对时设 LARK_EXT_BRAND=feishu 或 lark。");
  }
  setActiveBrand(best.brand);
  return best;
}
