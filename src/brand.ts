import { homedir } from "node:os";
import { join } from "node:path";
import { readFileSync } from "node:fs";

// Lark (larksuite.com) and Feishu (feishu.cn) run the same web IM gateway on different hosts, with the
// login cookie on a different domain. Which one to use: LARK_EXT_BRAND, else the brand lark-cli logged in
// with, else whichever domain has a Chrome session.
export type Brand = "lark" | "feishu";

export const COOKIE_DOMAIN: Record<Brand, string> = { lark: "larksuite.com", feishu: "feishu.cn" };
// Lark keeps the JP tenant host it always defaulted to; other Lark regions set LARK_EXT_GATEWAY.
export const DEFAULT_GATEWAYS: Record<Brand, string> = {
  lark: "https://internal-api-lark-api-jp.larksuite.com/im/gateway/",
  feishu: "https://internal-api-lark-api.feishu.cn/im/gateway/",
};

export function parseBrand(v: unknown): Brand | null {
  const s = typeof v === "string" ? v.trim().toLowerCase() : "";
  return s === "feishu" ? "feishu" : s === "lark" ? "lark" : null;
}

/** Brand from lark-cli's config: top-level brand, or the apps' brand when they all agree. */
export function brandFromLarkCliConfig(cfg: unknown): Brand | null {
  const c = cfg as { brand?: unknown; apps?: Array<{ brand?: unknown }> } | null;
  const top = parseBrand(c?.brand);
  if (top) return top;
  const brands = new Set((c?.apps ?? []).map((a) => parseBrand(a?.brand)).filter((b): b is Brand => b !== null));
  return brands.size === 1 ? [...brands][0] : null;
}

/** The configured brand, or null when nothing says (then the cookies decide). */
export function configuredBrand(env: Record<string, string | undefined> = process.env): Brand | null {
  const fromEnv = parseBrand(env.LARK_EXT_BRAND);
  if (fromEnv) return fromEnv;
  const dir = env.LARKSUITE_CLI_CONFIG_DIR ?? join(homedir(), ".lark-cli");
  try { return brandFromLarkCliConfig(JSON.parse(readFileSync(join(dir, "config.json"), "utf8"))); } catch { return null; }
}

let active: Brand | null = null;
/** Set once the login cookies are read: the gateway follows the domain the cookies came from. */
export function setActiveBrand(b: Brand) { active = b; }
export function activeBrand(): Brand { return active ?? configuredBrand() ?? "lark"; }

export function gatewayFor(brand: Brand, env: Record<string, string | undefined> = process.env): string {
  return env.LARK_EXT_GATEWAY || DEFAULT_GATEWAYS[brand];
}
