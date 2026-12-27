import { which } from "bun";
import { realpathSync, accessSync, constants, statSync } from "node:fs";
import { dirname, join } from "node:path";

// Find the real lark-cli on PATH, skipping our own shim dir (~/.local/bin by default).
// We never hardcode a path, so lark-cli updates (npm/pnpm/installer) keep working.
export function findRealLarkCli(selfDir?: string): string | null {
  const parts = (process.env.PATH ?? "").split(":");
  const skip = new Set<string>();
  if (selfDir) skip.add(realpathSafe(selfDir));
  for (const dir of parts) {
    if (!dir || skip.has(realpathSafe(dir))) continue;
    const p = which("lark-cli", { PATH: dir });
    if (p) { try { if (selfDir && realpathSafe(dirname(p)) === realpathSafe(selfDir)) continue; } catch {} return p; }
  }
  return null;
}
function realpathSafe(p: string): string { try { return realpathSync(p); } catch { return p; } }

export interface Ran { code: number; stdout: string; stderr: string; }
export async function runLarkCli(bin: string, args: string[], stdin?: string): Promise<Ran> {
  const proc = Bun.spawn([bin, ...args], { stdin: stdin != null ? new TextEncoder().encode(stdin) : "inherit", stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  const code = await proc.exited;
  return { code, stdout, stderr };
}

// Error codes that mean "the open API refuses this because the target is external/cross-tenant".
export const EXTERNAL_CODES = new Set([230038, 230027, 232033]);
export function externalErrorCode(stdout: string): number | null {
  // lark-cli --format json prints { ok:false, error:{ code } }
  try { const j = JSON.parse(stdout); const c = j?.error?.code; if (typeof c === "number" && EXTERNAL_CODES.has(c)) return c; } catch {}
  const m = stdout.match(/"code"\s*:\s*(230038|230027|232033)/);
  return m ? Number(m[1]) : null;
}

// The npm launcher also handles installation and Windows upgrade recovery.
export function nativeCli(launcher: string, command?: string): string {
  if (process.platform === "win32" || command === "install") return launcher;
  const script = realpathSafe(launcher);
  if (!script.endsWith("/@larksuite/cli/scripts/run.js")) return launcher;
  const bin = join(dirname(dirname(script)), "bin", "lark-cli");
  try {
    accessSync(bin, constants.X_OK);
    if (statSync(bin).isFile()) return bin;
  } catch { /* let run.js bootstrap a missing binary */ }
  return launcher;
}
