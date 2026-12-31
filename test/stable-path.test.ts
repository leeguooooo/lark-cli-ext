import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stablePath } from "../src/stable-path.ts";

test("a Homebrew install is named by the link that outlives its version", () => {
  const prefix = mkdtempSync(join(tmpdir(), "brew-path-"));
  try {
    const keg = join(prefix, "Cellar", "lark-use", "1.2.3", "libexec");
    mkdirSync(keg, { recursive: true });
    mkdirSync(join(prefix, "opt"));
    writeFileSync(join(keg, "lark-use"), "");
    // Without the link, the real path is the only one that works.
    expect(stablePath(join(keg, "lark-use"))).toBe(join(keg, "lark-use"));
    symlinkSync("../Cellar/lark-use/1.2.3", join(prefix, "opt", "lark-use"));
    expect(stablePath(join(keg, "lark-use"))).toBe(join(prefix, "opt", "lark-use", "libexec", "lark-use"));
    expect(stablePath("/Users/me/.local/bin/lark-use")).toBe("/Users/me/.local/bin/lark-use");
  } finally {
    rmSync(prefix, { recursive: true, force: true });
  }
});
