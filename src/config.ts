import { homedir } from "node:os";
import { join } from "node:path";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";

export const DIR = process.env.LARK_EXT_HOME ?? join(homedir(), ".lark-cli-ext");
const CACHE = join(DIR, "chat-map.json");

interface Cache { [ocId: string]: { numeric: string; at: number } }

function load(): Cache { try { return JSON.parse(readFileSync(CACHE, "utf8")); } catch { return {}; } }
function save(c: Cache) { mkdirSync(DIR, { recursive: true }); writeFileSync(CACHE, JSON.stringify(c, null, 2)); }

export function getCached(ocId: string): string | null { return load()[ocId]?.numeric ?? null; }
export function putCached(ocId: string, numeric: string) { const c = load(); c[ocId] = { numeric, at: Date.now() }; save(c); }
