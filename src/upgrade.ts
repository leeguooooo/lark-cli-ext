// `lark-use upgrade` and the daily "new version" notice, per the use-family convention
// (leeguooooo/plugins docs/upgrade.md): upgrade / upgrade --check / upgrade --json, exit 2 when the check or
// download fails. The upgrade reruns install.sh pinned to the checked tag, into the directory this binary runs
// from, and never adds anything the user did not have: no lark-cli install, no shim install.
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";

export const NAME = "lark-use";
/** The name up to 0.5.x. The update-check cache stays in its directory. */
const OLD_NAME = "lark-cli-ext";
/** Tried in this order: the old name answers wherever the repository is not (yet) reachable under the new one. */
export const REPOS = ["leeguooooo/lark-use", "leeguooooo/lark-cli-ext"];
const installUrl = (repo: string) => `https://raw.githubusercontent.com/${repo}/main/install.sh`;
const latestUrl = (repo: string) => `https://api.github.com/repos/${repo}/releases/latest`;
/** Anonymous API calls hit rate limits; the public page redirects to /releases/tag/<tag> with no token. */
const latestPageUrl = (repo: string) => `https://github.com/${repo}/releases/latest`;
export const LATEST_PAGE_URL_ENV = "LARK_EXT_UPGRADE_LATEST_PAGE_URL";
/** Tests: a local release endpoint and a local installer script instead of GitHub. */
export const LATEST_URL_ENV = "LARK_EXT_UPGRADE_LATEST_URL";
export const INSTALLER_ENV = "LARK_EXT_UPGRADE_INSTALLER";
export const UPDATE_CHECK_COMMAND = "_update-check";
const DAY_MS = 24 * 60 * 60 * 1000;

type Env = Record<string, string | undefined>;
export type Version = [number, number, number];

export function parseVersion(raw: string): Version | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(raw.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}
export function compareVersions(a: Version, b: Version): number {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  return 0;
}

export type Latest = { tag: string; repo: string } | { error: string };

/** Newest non-prerelease tag and the repository that answered; never throws. */
export async function fetchLatest(env: Env = process.env, timeoutMs = 3000): Promise<Latest> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  let first: Latest | null = null;
  try {
    for (const repo of env[LATEST_URL_ENV] ? REPOS.slice(0, 1) : REPOS) {
      const r = await latestFrom(repo, env, ctl.signal);
      if ("tag" in r) return r;
      first ??= r;
    }
    return first!;
  } catch (e) {
    return { error: (e as Error).name === "AbortError" ? "timed out after " + timeoutMs + "ms" : String((e as Error).message ?? e) };
  } finally { clearTimeout(timer); }
}

async function latestFrom(repo: string, env: Env, signal: AbortSignal): Promise<Latest> {
  const token = env.GITHUB_TOKEN || env.GH_TOKEN;
  const res = await fetch(env[LATEST_URL_ENV] || latestUrl(repo), {
    signal,
    headers: { "user-agent": NAME + "-upgrade", accept: "application/vnd.github+json", ...(token ? { authorization: "Bearer " + token } : {}) },
  });
  if (res.status === 403 || res.status === 429) {
    await res.body?.cancel();
    const page = await fetch(env[LATEST_PAGE_URL_ENV] || (env[LATEST_URL_ENV] ? "" : latestPageUrl(repo)) || "about:blank", { signal, redirect: "manual" }).catch(() => null);
    const loc = page?.headers.get("location") ?? "";
    const m = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/releases\/tag\/([^/?#]+)$/.exec(loc);
    if (m && REPOS.includes(m[1]) && parseVersion(m[2])) return { tag: m[2], repo: m[1] };
    return { error: "HTTP " + res.status + " (public release page gave no tag)" };
  }
  if (!res.ok) return { error: "HTTP " + res.status };
  const tag = ((await res.json()) as { tag_name?: unknown })?.tag_name;
  if (typeof tag !== "string" || !parseVersion(tag)) return { error: "unexpected release payload" };
  return { tag, repo };
}

/** The installed binary to replace; null when running from source under bun (upgrade with git pull). */
export function installedBinary(execPath = process.execPath): string | null {
  let p = execPath;
  try { p = realpathSync(execPath); } catch {}
  return /^bun(\.exe)?$/i.test(basename(p)) ? null : p;
}

export interface UpgradeDeps { env?: Env; execPath?: string; log?: (s: string) => void; err?: (s: string) => void }

/** Returns the exit code. */
export async function cmdUpgrade(current: string, flags: { check: boolean; json: boolean }, deps: UpgradeDeps = {}): Promise<number> {
  const env = deps.env ?? process.env;
  const log = deps.log ?? ((s) => process.stdout.write(s + "\n"));
  const err = deps.err ?? ((s) => process.stderr.write(s + "\n"));
  const latest = await fetchLatest(env);
  const latestV = "tag" in latest ? latest.tag.replace(/^v/, "") : null;
  const cur = parseVersion(current), lat = latestV ? parseVersion(latestV) : null;
  const behind = !!(cur && lat && compareVersions(cur, lat) < 0);
  if (flags.json) {
    log(JSON.stringify({ name: NAME, current, latest: latestV, update_available: behind, skills: [], ...("error" in latest ? { error: latest.error } : {}) }, null, 2));
    return "error" in latest ? 2 : 0;
  }
  if ("error" in latest) { err(NAME + ": could not check the latest release (" + latest.error + ")"); return 2; }
  if (flags.check) { log(behind ? `${NAME} ${current} -> ${latestV}` : `${NAME} ${current} is up to date`); return 0; }
  if (!behind) { log(`${NAME} ${current} is up to date`); return 0; }
  const bin = installedBinary(deps.execPath);
  if (!bin) { err(NAME + ": running from source; update it with git pull"); return 2; }
  log(`${NAME} ${current} -> ${latestV}`);
  const local = env[INSTALLER_ENV];
  const run = spawnSync("sh", local ? [local] : ["-c", 'curl -fsSL "$1" | sh', "sh", installUrl(latest.repo)], {
    stdio: ["ignore", "inherit", "inherit"],
    env: { ...env, LARK_EXT_VERSION: latest.tag, LARK_EXT_INSTALL_DIR: dirname(bin), LARK_EXT_NO_LARKCLI: "1", LARK_EXT_NO_SHIM: "1" },
  });
  if (run.status !== 0) { err(NAME + ": upgrade failed (installer exit " + (run.status ?? "spawn-failed") + "); the installed binary is unchanged"); return 2; }
  // Read the version back from what was installed: a zero exit that left the old binary is a failure.
  const after = spawnSync(bin, ["--version"], { encoding: "utf8", env: { ...env, LARK_CLI_EXT_NO_UPDATE_CHECK: "1" } });
  let got = "";
  try { got = String(JSON.parse(after.stdout).version ?? ""); } catch {}
  if (got !== latestV) { err(NAME + ": installer finished but " + bin + " reports " + (got || "nothing")); return 2; }
  log(NAME + " upgraded to " + latestV);
  return 0;
}

// ---- daily notice ---------------------------------------------------------------------------------------------

function cachePath(env: Env): string {
  return join(env.XDG_CACHE_HOME || join(homedir(), ".cache"), OLD_NAME, "update-check.json");
}
function readCache(env: Env): { checked_at: number; latest: string | null } | null {
  try {
    const raw = JSON.parse(readFileSync(cachePath(env), "utf8"));
    return typeof raw.checked_at === "number" ? { checked_at: raw.checked_at, latest: typeof raw.latest === "string" ? raw.latest : null } : null;
  } catch { return null; }
}
function writeCache(env: Env, now: number, latest: string | null) {
  const p = cachePath(env);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify({ checked_at: Math.floor(now / 1000), latest }) + "\n");
}

/** Commands that never check: upgrade itself, version/help, the hidden ones (the lark-cli shim runs on every lark-cli call). */
export function noticeDisabled(env: Env, cmd: string | undefined): boolean {
  if (env.CI || env.LARK_USE_NO_UPDATE_CHECK || env.LARK_CLI_EXT_NO_UPDATE_CHECK || env.USE_NO_UPDATE_CHECK) return true;
  return cmd === undefined || cmd.startsWith("_") || ["upgrade", "version", "--version", "-v", "help", "--help", "-h"].includes(cmd);
}

/** One stderr line when the cached latest is newer; a stale cache sends a detached `_update-check`, never waited for. */
export function maybeNotice(current: string, cmd: string | undefined, selfCommand: string[], env: Env = process.env, now = Date.now()) {
  if (noticeDisabled(env, cmd)) return;
  const cache = readCache(env);
  const cur = parseVersion(current), lat = cache?.latest ? parseVersion(cache.latest) : null;
  if (cur && lat && compareVersions(cur, lat) < 0)
    process.stderr.write(`${NAME} ${cache!.latest} is available (you have ${current}). Upgrade: ${NAME} upgrade\n`);
  if (cache && now - cache.checked_at * 1000 < DAY_MS) return;
  try {
    writeCache(env, now, cache?.latest ?? null); // claim the slot first: concurrent calls start one check
    const [c, ...a] = selfCommand;
    spawn(c, [...a, UPDATE_CHECK_COMMAND], { stdio: "ignore", detached: true, env: env as NodeJS.ProcessEnv }).unref();
  } catch { /* silent by convention */ }
}

export async function runUpdateCheck(env: Env = process.env) {
  const latest = await fetchLatest(env, 2000);
  writeCache(env, Date.now(), "tag" in latest ? latest.tag.replace(/^v/, "") : readCache(env)?.latest ?? null);
}
