import { homedir } from "node:os";
import { join } from "node:path";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { activeBrand } from "./brand.ts";

// The directory keeps the old name (lark-cli-ext), so nobody's cache has to move.
export const DIR = process.env.LARK_EXT_HOME ?? join(homedir(), ".lark-cli-ext");
const CACHE = join(DIR, "chat-map.json");

interface Cache { [ocId: string]: { numeric: string; at: number } }

function load(): Cache { try { return JSON.parse(readFileSync(CACHE, "utf8")); } catch { return {}; } }
function save(c: Cache) { mkdirSync(DIR, { recursive: true }); writeFileSync(CACHE, JSON.stringify(c, null, 2)); }

// Numeric ids belong to one brand's gateway: Feishu entries get a prefix, Lark keeps its old keys.
const scoped = (k: string) => (activeBrand() === "feishu" ? "feishu:" + k : k);
export function getCached(ocId: string): string | null { return load()[scoped(ocId)]?.numeric ?? null; }
export function putCached(ocId: string, numeric: string) { const c = load(); c[scoped(ocId)] = { numeric, at: Date.now() }; save(c); }
