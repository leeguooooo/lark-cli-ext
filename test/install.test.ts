// install.sh against a fake GitHub: a curl on PATH that serves files from a directory.
import { afterAll, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(realpathSync(tmpdir()), "lark-install-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const web = join(root, "web"), tools = join(root, "tools");
mkdirSync(tools);
const script = (path: string, body: string) => writeFileSync(path, "#!/bin/sh\n" + body, { mode: 0o755 });
script(join(tools, "curl"), [
  'out=""; url=""',
  'while [ $# -gt 0 ]; do case "$1" in -o) out=$2; shift ;; --retry) shift ;; -*) ;; *) url=$1 ;; esac; shift; done',
  'f="' + web + '/${url#https://github.com/}"',
  '[ -f "$f" ] || exit 22',
  '[ "$out" = /dev/null ] || cp "$f" "$out"',
].join("\n") + "\n");
script(join(tools, "uname"), '[ "$1" = -s ] && echo Darwin || echo arm64\n');

/** Publish a release whose program prints its version, with the given asset names. */
function release(repo: string, path: string, version: string, names: string[]) {
  const dir = join(web, repo, "releases", path), work = join(root, "work");
  mkdirSync(dir, { recursive: true }); mkdirSync(work, { recursive: true });
  for (const n of names) {
    script(join(work, n), 'echo "' + version + ' $*"\n');
    const tgz = join(dir, n + "-darwin-arm64.tar.gz");
    expect(Bun.spawnSync(["tar", "-czf", tgz, "-C", work, n]).exitCode).toBe(0);
    writeFileSync(tgz + ".sha256", new Bun.CryptoHasher("sha256").update(readFileSync(tgz)).digest("hex") + "  " + n + "\n");
  }
}
const both = ["lark-use", "lark-cli-ext"], old = ["lark-cli-ext"];
function install(dir: string, env: Record<string, string> = {}) {
  const r = Bun.spawnSync(["sh", join(import.meta.dir, "..", "install.sh")], {
    env: { PATH: tools + ":" + process.env.PATH, HOME: root, LARK_EXT_INSTALL_DIR: dir, LARK_EXT_NO_LARKCLI: "1", LARK_EXT_NO_SHIM: "1", ...env } });
  return { code: r.exitCode, text: r.stdout.toString() + r.stderr.toString() };
}
const says = (dir: string, name: string, ...args: string[]) => Bun.spawnSync([join(dir, name), ...args]).stdout.toString().trim();
const fresh = () => rmSync(web, { recursive: true, force: true });

test("a new install has both commands, one program", () => {
  fresh(); release("leeguooooo/lark-use", "latest/download", "0.6.0", both);
  const dir = join(root, "new");
  expect(install(dir)).toMatchObject({ code: 0 });
  expect(says(dir, "lark-use", "x")).toBe("0.6.0 x");
  expect(says(dir, "lark-cli-ext", "x")).toBe("0.6.0 x");
  expect(readlinkSync(join(dir, "lark-cli-ext"))).toBe("lark-use");
});

test("over an old install: the old file becomes the link, and an installed shim reaches the new program", () => {
  fresh(); release("leeguooooo/lark-cli-ext", "download/v0.6.0", "0.6.0", both); // the repository is not renamed yet
  const dir = join(root, "upgrade");
  mkdirSync(dir);
  script(join(dir, "lark-cli-ext"), "echo 0.5.1\n");
  script(join(dir, "lark-cli"), "# lark-cli-ext shim\nexec '" + dir + "/lark-cli-ext' __shim \"$@\"\n");
  const shim = readFileSync(join(dir, "lark-cli"), "utf8");
  expect(install(dir, { LARK_EXT_VERSION: "v0.6.0" })).toMatchObject({ code: 0 });
  expect(lstatSync(join(dir, "lark-cli-ext")).isSymbolicLink()).toBe(true);
  expect(says(dir, "lark-cli", "im")).toBe("0.6.0 __shim im");
  expect(readFileSync(join(dir, "lark-cli"), "utf8")).toBe(shim);
  expect(install(dir, { LARK_EXT_VERSION: "v0.6.0" })).toMatchObject({ code: 0 }); // again, over the link
  expect(says(dir, "lark-cli-ext")).toBe("0.6.0");
});

test("a pinned release from before the rename still installs, under both names", () => {
  fresh(); release("leeguooooo/lark-use", "download/v0.5.1", "0.5.1", old);
  const dir = join(root, "pinned");
  expect(install(dir, { LARK_EXT_VERSION: "v0.5.1" })).toMatchObject({ code: 0 });
  expect(says(dir, "lark-use")).toBe("0.5.1");
  expect(says(dir, "lark-cli-ext")).toBe("0.5.1");
});

test("no release, or a wrong checksum: nothing is replaced", () => {
  fresh();
  const dir = join(root, "none");
  expect(install(dir).code).toBe(1);
  expect(existsSync(dir)).toBe(false);
  release("leeguooooo/lark-use", "latest/download", "0.6.0", both);
  writeFileSync(join(web, "leeguooooo/lark-use/releases/latest/download/lark-use-darwin-arm64.tar.gz.sha256"), "0000  x\n");
  const r = install(dir);
  expect(r.code).toBe(1);
  expect(r.text).toContain("checksum mismatch");
  expect(existsSync(dir)).toBe(false);
});
