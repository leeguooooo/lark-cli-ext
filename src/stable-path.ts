import { existsSync } from "node:fs";

/** Homebrew gives each version its own folder and deletes the old one on upgrade. What is written to disk names its fixed link instead. */
export function stablePath(path: string): string {
  const m = /^(.*)\/Cellar\/([^/]+)\/[^/]+\/(.+)$/.exec(path);
  const stable = m && `${m[1]}/opt/${m[2]}/${m[3]}`;
  return stable && existsSync(stable) ? stable : path;
}
