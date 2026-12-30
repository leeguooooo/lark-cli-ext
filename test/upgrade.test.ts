import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync, chmodSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cmdUpgrade, compareVersions, fetchLatest, noticeDisabled, parseVersion } from "../src/upgrade.ts";

let tag = "v0.4.0";
const server = Bun.serve({ port: 0, fetch: () => Response.json({ tag_name: tag }) });
afterAll(() => server.stop(true));
const dir = realpathSync(mkdtempSync(join(tmpdir(), "ext-upgrade-")));
const bin = join(dir, "lark-use");
const fake = (v: string) => { writeFileSync(bin, "#!/bin/sh\necho '{\"version\":\"" + v + "\"}'\n"); chmodSync(bin, 0o755); };
// Installer stand-in: records the env it got and installs a binary reporting the pinned version.
const installer = join(dir, "install.sh");
writeFileSync(installer, [
  "env | grep '^LARK_EXT_' | sort > \"" + dir + "/installer-env\"",
  "v=\"${LARK_EXT_VERSION#v}\"",
  "cat > \"$LARK_EXT_INSTALL_DIR/lark-use\" <<EOF",
  "#!/bin/sh",
  "echo '{\"version\":\"$v\"}'",
  "EOF",
  "chmod 755 \"$LARK_EXT_INSTALL_DIR/lark-use\"",
].join("\n") + "\n");
const env = () => ({ LARK_EXT_UPGRADE_LATEST_URL: server.url.href, LARK_EXT_UPGRADE_INSTALLER: installer, PATH: process.env.PATH });
const run = async (current: string, flags = { check: false, json: false }, execPath = bin) => {
  const out: string[] = [], err: string[] = [];
  const code = await cmdUpgrade(current, flags, { env: env(), execPath, log: (s) => out.push(s), err: (s) => err.push(s) });
  return { code, out: out.join("\n"), err: err.join("\n") };
};

test("versions", () => {
  expect(compareVersions(parseVersion("v0.3.0")!, parseVersion("0.10.0")!)).toBe(-1);
  expect(parseVersion("0.3")).toBeNull();
});

test("--json and --check change nothing", async () => {
  fake("0.3.0");
  const j = await run("0.3.0", { check: false, json: true });
  expect(j.code).toBe(0);
  expect(JSON.parse(j.out)).toEqual({ name: "lark-use", current: "0.3.0", latest: "0.4.0", update_available: true, skills: [] });
  expect((await run("0.3.0", { check: true, json: false })).out).toBe("lark-use 0.3.0 -> 0.4.0");
  expect((await run("0.4.0", { check: true, json: false })).out).toBe("lark-use 0.4.0 is up to date");
  expect(readFileSync(bin, "utf8")).toContain('"0.3.0"');
});

test("upgrade pins the tag, installs in place, adds no shim or lark-cli, reads the version back", async () => {
  fake("0.3.0");
  const r = await run("0.3.0");
  expect(r.err).toBe("");
  expect(r.code).toBe(0);
  expect(r.out).toContain("upgraded to 0.4.0");
  const seen = readFileSync(join(dir, "installer-env"), "utf8");
  expect(seen).toContain("LARK_EXT_VERSION=v0.4.0");
  expect(seen).toContain("LARK_EXT_INSTALL_DIR=" + dir);
  expect(seen).toContain("LARK_EXT_NO_SHIM=1");
  expect(seen).toContain("LARK_EXT_NO_LARKCLI=1");
});

test("a source checkout is not replaced, and a failed check exits 2", async () => {
  expect((await run("0.3.0", { check: false, json: false }, "/opt/homebrew/bin/bun")).code).toBe(2);
  tag = "garbage";
  expect((await run("0.3.0", { check: true, json: false })).code).toBe(2);
  tag = "v0.4.0";
});

test("notice skips CI, opt-outs, upgrade and hidden commands", () => {
  expect(noticeDisabled({}, "send-chat")).toBe(false);
  expect(noticeDisabled({ USE_NO_UPDATE_CHECK: "1" }, "send-chat")).toBe(true);
  expect(noticeDisabled({ LARK_CLI_EXT_NO_UPDATE_CHECK: "1" }, "send-chat")).toBe(true);
  expect(noticeDisabled({ LARK_USE_NO_UPDATE_CHECK: "1" }, "send-chat")).toBe(true);
  expect(noticeDisabled({ CI: "1" }, "send-chat")).toBe(true);
  for (const c of ["upgrade", "--version", "__shim", "_update-check", undefined]) expect(noticeDisabled({}, c)).toBe(true);
});

test("the old repository name answers while the new one does not, and a rate-limited check follows the release page", async () => {
  const real = globalThis.fetch;
  const asked: string[] = [];
  const answer = (f: (url: string) => Response) => { asked.length = 0; globalThis.fetch = (async (u: any) => { asked.push(String(u)); return f(String(u)); }) as any; };
  try {
    answer((u) => u.includes("/lark-use/") ? new Response("", { status: 404 }) : Response.json({ tag_name: "v0.6.0" }));
    expect(await fetchLatest({})).toEqual({ tag: "v0.6.0", repo: "leeguooooo/lark-cli-ext" });
    answer(() => Response.json({ tag_name: "v0.6.0" }));
    expect(await fetchLatest({})).toEqual({ tag: "v0.6.0", repo: "leeguooooo/lark-use" });
    expect(asked.length).toBe(1);
    answer((u) => u.includes("api.github.com") ? new Response("", { status: 403 })
      : new Response(null, { status: 302, headers: { location: "https://github.com/leeguooooo/lark-use/releases/tag/v0.6.1" } }));
    expect(await fetchLatest({})).toEqual({ tag: "v0.6.1", repo: "leeguooooo/lark-use" });
  } finally { globalThis.fetch = real; }
});
