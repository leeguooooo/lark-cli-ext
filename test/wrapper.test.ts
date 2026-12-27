import { expect, test } from "bun:test";
import { realpathSync, mkdirSync, mkdtempSync, writeFileSync, symlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nativeCli } from "../src/larkcli.ts";
import { wrapper } from "../src/wrapper.ts";

test("npm shim preserves streams and status, delegates special commands and missing installs", () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "lark cli '"));
  try {
    const pkg = join(root, "@larksuite/cli");
    for (const dir of ["scripts", "bin"]) mkdirSync(join(pkg, dir), {recursive:true});
    const launcher = join(root, "lark-cli");
    const bin = join(pkg, "bin/lark-cli");
    const shim = join(root, "shim/lark-cli");
    mkdirSync(join(root,"shim"));
    const script = (path:string, body:string) => writeFileSync(path, "#!/bin/sh\n"+body, {mode:0o755});
    script(join(pkg, "scripts/run.js"), "echo node");
    symlinkSync(join(pkg, "scripts/run.js"), launcher);
    script(bin, 'echo "$2"; /bin/cat; echo error >&2; exit 17');
    script(join(root,"ext"), 'echo "$1"');
    writeFileSync(shim, wrapper(join(root,"ext"), "# shim"), {mode:0o755});
    const run = (...args:string[]) => Bun.spawnSync([shim,...args], {
      env:{PATH:join(root,"shim")+":"+root},stdin:Buffer.from("input")});
    expect(nativeCli(launcher,"install")).toBe(launcher);
    if (process.platform !== "win32") expect(nativeCli(launcher,"im")).toBe(bin);
    const r = run("im","read data");
    expect(r.stdout.toString()).toBe("read data\ninput");
    expect(r.stderr.toString()).toBe("error\n");
    expect(r.exitCode).toBe(17);
    for (const args of [["auth"],["config"],["profile"],["install"],["im","+chat-search"],["im","+messages-send"]])
      expect(run(...args).stdout.toString()).toBe("__shim\n");
    rmSync(bin);
    expect(nativeCli(launcher,"im")).toBe(launcher);
    expect(run("--version").stdout.toString()).toBe("__shim\n");
  } finally { rmSync(root, {recursive:true,force:true}); }
});
