// `im +chat-search` only knows group chats, so looking a person up by English name says "not found"
// although the 1:1 chat exists. For a plain keyword search as the user we ask
// `contact +search-user` at the same time and add the matching 1:1 chats as `data.p2p_chats`.
// `data.chats` stays exactly what lark-cli returned: callers take `.data.chats[0]` as a group.
import { mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DIR } from "./config.ts";
import { runLarkCli } from "./larkcli.ts";

const VALUE_FLAGS = new Set(["--as", "--query", "--format", "--jq", "--page-size", "--page-limit", "--page-delay", "--sort", "--profile"]);
const BOOL_FLAGS = new Set(["--json", "--page-all"]);
const MAX_QUERY = 50;       // contact +search-user limit, in characters
const GRACE_MS = 1500;      // longest wait for the contact lookup once chat-search is done
const HINT = "找人请用 lark-cli contact +search-user --as user --query <名字>，结果里有 p2p_chat_id";

export interface Plan { query: string; profile?: string; explicitUser: boolean; json: boolean; }

/** null = run lark-cli untouched: bot identity, no keyword, or any flag that narrows the search to
 *  certain groups, continues a page, or that we don't know; also a login known to lack the permission. */
export function planChatSearch(args: string[], skip: (profile?: string) => boolean = knownNoScope): Plan | null {
  const v: Record<string, string> = {};
  for (let i = 2; i < args.length; i++) {
    const eq = args[i].indexOf("=");
    let name = args[i].startsWith("--") && eq > 0 ? args[i].slice(0, eq) : args[i];
    if (name === "-q") name = "--jq";
    if (BOOL_FLAGS.has(name) && eq < 0) { v[name] = "true"; continue; }
    if (!VALUE_FLAGS.has(name)) return null;
    const value = args[i].startsWith("--") && eq > 0 ? args[i].slice(eq + 1) : args[++i];
    if (value == null) return null;
    v[name] = value;
  }
  const query = v["--query"]?.trim();
  if (!query || [...query].length > MAX_QUERY) return null;
  const as = v["--as"];
  if (as != null && as !== "user") return null;
  const json = v["--jq"] == null && (v["--json"] != null || (v["--format"] ?? "json") === "json");
  // Without --as the identity comes from lark-cli's config; only its JSON output tells us which it was.
  if (as == null && !json) return null;
  if (skip(v["--profile"])) return null;
  return { query, profile: v["--profile"], explicitUser: as === "user", json };
}

export interface P2pChat { chat_id: string; chat_mode: "p2p"; name: string; open_id: string; enterprise_email: string; match_segments: string[]; }

export function p2pChats(contactStdout: string): P2pChat[] | null {
  try {
    const j = JSON.parse(contactStdout);
    if (j?.ok !== true || !Array.isArray(j.data?.users)) return null;
    return j.data.users.filter((u: any) => u?.p2p_chat_id).map((u: any) => ({
      chat_id: u.p2p_chat_id, chat_mode: "p2p", name: u.localized_name ?? "", open_id: u.open_id ?? "",
      enterprise_email: u.enterprise_email ?? "", match_segments: u.match_segments ?? [],
    }));
  } catch { return null; }
}

/** Insert data.p2p_chats as text, leaving every other byte as lark-cli wrote it. null = unexpected layout. */
export function addP2pChats(stdout: string, chats: P2pChat[]): string | null {
  // A raw newline can't occur inside a JSON string, so this only matches the top-level key.
  const m = /^  "data": \{\n/m.exec(stdout);
  if (!m) return null;
  const at = m.index + m[0].length;
  const block = '    "p2p_chats": ' + JSON.stringify(chats, null, 2).replace(/\n/g, "\n    ") + ",\n";
  const merged = stdout.slice(0, at) + block + stdout.slice(at);
  try { return Array.isArray(JSON.parse(merged).data.p2p_chats) ? merged : null; } catch { return null; }
}

// A login without the contact permission stays that way until the next login, so remember it for a day
// instead of asking on every search. The shim forgets it on `auth` / `config` / `profile` commands.
const NO_SCOPE_DIR = join(DIR, "no-contact-scope");
const NO_SCOPE_MS = 24 * 60 * 60 * 1000;
const noScopeFile = (profile?: string) =>
  join(NO_SCOPE_DIR, Bun.hash(JSON.stringify([profile ?? "", ...["PROFILE", "APP_ID", "CONFIG_DIR"].map((k) => process.env["LARKSUITE_CLI_" + k] ?? "")])).toString(16));
function knownNoScope(profile?: string): boolean {
  try { return Date.now() - statSync(noScopeFile(profile)).mtimeMs < NO_SCOPE_MS; } catch { return false; }
}
function rememberNoScope(profile?: string) {
  try { mkdirSync(NO_SCOPE_DIR, { recursive: true }); writeFileSync(noScopeFile(profile), ""); } catch {}
}
export function forgetNoScope() { try { rmSync(NO_SCOPE_DIR, { recursive: true, force: true }); } catch {} }

type Lookup = P2pChat[] | "no-scope" | null;   // null = failed or too slow

async function lookUp(real: string, plan: Plan): Promise<Lookup> {
  const r = await runLarkCli(real, ["contact", "+search-user", "--as", "user", "--query", plan.query, "--has-chatted", "--format", "json",
    ...(plan.profile != null ? ["--profile", plan.profile] : [])], "");
  if (r.code === 0) return p2pChats(r.stdout);
  if (!/"subtype"\s*:\s*"(missing_scope|token_scope_insufficient|app_scope_not_applied)"/.test(r.stdout + r.stderr)) return null;
  rememberNoScope(plan.profile);
  return "no-scope";
}

export async function runChatSearch(real: string, args: string[], plan: Plan): Promise<number> {
  const contact: Promise<Lookup> = lookUp(real, plan).catch(() => null);

  const main = Bun.spawn([real, ...args], { stdin: "inherit", stdout: plan.json ? "pipe" : "inherit", stderr: "inherit" });
  const stdout = plan.json ? await new Response(main.stdout as ReadableStream).text() : "";
  const code = await main.exited;
  // Bun.write waits for a slow reader; process.stdout.write + process.exit could cut a long page off.
  const print = async (s: string) => { try { await Bun.write(Bun.stdout, s); } catch {} return code; };

  if (code !== 0) return print(stdout);
  if (!plan.explicitUser) {
    let who: unknown;
    try { who = JSON.parse(stdout).identity; } catch {}
    if (who !== "user") return print(stdout);
  }
  const found = await Promise.race([contact, Bun.sleep(GRACE_MS).then(() => null)]);
  if (found === "no-scope") {
    await print(stdout);
    process.stderr.write("lark-cli-ext: 登录没有联系人权限（contact:user:search），只搜了群；重新登录加上权限前不再查私聊\n");
    return code;
  }
  if (found == null) { await print(stdout); process.stderr.write("lark-cli-ext: 没查成私聊，以上只有群。" + HINT + "\n"); return code; }
  if (!found.length) return print(stdout);
  const merged = plan.json ? addP2pChats(stdout, found) : null;
  if (merged != null) return print(merged);
  await print(stdout);
  process.stderr.write("lark-cli-ext: 另有 " + found.length + " 个匹配的私聊没列在上面：" + found.map((c) => c.name + " " + c.chat_id).join("，") + "\n");
  return code;
}
