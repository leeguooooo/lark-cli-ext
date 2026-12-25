import { expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addP2pChats, p2pChats, planChatSearch } from "../src/chat-search.ts";

const CS = ["im", "+chat-search"];
const SAMPLE = [...CS, "--as", "user", "--query", "sample"];
const CLI = join(import.meta.dir, "..", "src", "cli.ts");
// lark-cli escapes "<" in JSON; the escape must survive.
const groups = (identity = "user", n = 1) => JSON.stringify({ ok: true, identity, data: {
  chats: Array.from({ length: n }, (_, i) => ({ chat_id: "oc_group" + i, name: "示例群 <a&b>" })), has_more: false, total: n } }, null, 2)
  .replaceAll("<", "\\" + "u003c") + "\n";
const contact = JSON.stringify({ ok: true, identity: "user", data: { users: [
  { open_id: "ou_sample1", localized_name: "示例甲", enterprise_email: "sample@example.com", p2p_chat_id: "oc_p2p1", has_chatted: true, match_segments: ["Sample"] },
  { open_id: "ou_sample2", localized_name: "示例乙", p2p_chat_id: "" },
] } });
const NO_SCOPE = '{"ok":false,"error":{"type":"authorization","subtype":"missing_scope"}}';

interface Fake { chat?: string; chatCode?: number; contact?: string; contactCode?: number; contactSleep?: number }
/** Runs the real shim entry against a fake lark-cli; several commands share one home. */
async function shimAll(cmds: string[][], o: Fake = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "ext-chat-search-")));
  const asked = join(dir, "contact.args");
  try {
    writeFileSync(join(dir, "chat.out"), o.chat ?? groups());
    writeFileSync(join(dir, "contact.out"), o.contact ?? contact);
    writeFileSync(join(dir, "lark-cli"), [
      "#!/bin/sh",
      'if [ "$1" = contact ]; then',
      '  echo "$@" > "' + asked + '"',
      "  sleep " + (o.contactSleep ?? 0),
      '  cat "' + dir + '/contact.out"; exit ' + (o.contactCode ?? 0),
      "fi",
      "echo progress >&2",
      'cat "' + dir + '/chat.out"; exit ' + (o.chatCode ?? 0),
    ].join("\n") + "\n");
    chmodSync(join(dir, "lark-cli"), 0o755);
    const runs = [];
    for (const args of cmds) {
      rmSync(asked, { force: true });
      const t = Date.now();
      const p = Bun.spawn([process.execPath, CLI, "__shim", ...args], { stdin: "ignore", stdout: "pipe", stderr: "pipe",
        env: { ...process.env, HOME: join(dir, "home"), LARK_EXT_HOME: join(dir, "ext"), PATH: dir + ":/usr/bin:/bin" } });
      const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
      runs.push({ out, err, code, ms: Date.now() - t, contactArgs: existsSync(asked) ? readFileSync(asked, "utf8").trim() : null });
    }
    return runs;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
const shim = async (args: string[], o?: Fake) => (await shimAll([args], o))[0];

test("plan: only a plain keyword search as the user", () => {
  const plan = (args: string[]) => planChatSearch(args, () => false);
  expect(plan(SAMPLE)).toEqual({ query: "sample", profile: undefined, explicitUser: true, json: true });
  expect(plan([...CS, "--query=sample", "--profile", "p"])).toEqual({ query: "sample", profile: "p", explicitUser: false, json: true });
  expect(plan([...SAMPLE, "-q", ".data"])?.json).toBe(false);
  expect(plan([...SAMPLE, "--format", "table"])?.json).toBe(false);
  for (const extra of [["--as", "bot"], ["--as=bot"], ["--member-ids", "ou_sample1"], ["--page-token", "x"], ["--search-types", "private"],
    ["--chat-modes", "group"], ["--is-manager"], ["--exclude-muted"], ["--disable-search-by-user"], ["--dry-run"], ["--help"], ["--jq", "."]])
    expect(plan([...CS, "--query", "sample", ...extra])).toBeNull();
  expect(plan([...CS, "--as", "user"])).toBeNull();
  expect(plan([...CS, "--as", "user", "--query", "x".repeat(51)])).toBeNull();
  expect(planChatSearch(SAMPLE, () => true)).toBeNull();
});

test("p2pChats keeps users with a chat; bad output is null", () => {
  expect(p2pChats(contact)!.map((c) => c.chat_id)).toEqual(["oc_p2p1"]);
  expect(p2pChats('{"ok":false}')).toBeNull();
  expect(p2pChats("oops")).toBeNull();
});

test("addP2pChats refuses a layout it doesn't know", () => {
  expect(addP2pChats('{"data":{"chats":[]}}', [])).toBeNull();
});

test("match: p2p_chats is added and everything else is byte-identical", async () => {
  const r = await shim([...SAMPLE, "--profile", "p"]);
  expect(r.code).toBe(0);
  expect(r.err).toBe("progress\n");
  expect(JSON.parse(r.out).data.p2p_chats).toEqual([{ chat_id: "oc_p2p1", chat_mode: "p2p", name: "示例甲", open_id: "ou_sample1", enterprise_email: "sample@example.com", match_segments: ["Sample"] }]);
  expect(r.out.replace(/    "p2p_chats": \[[^]*?\n    \],\n/, "")).toBe(groups());
  expect(r.contactArgs).toBe("contact +search-user --as user --query sample --has-chatted --format json --profile p");
});

test("no match: output untouched", async () => {
  const r = await shim(SAMPLE, { contact: '{"ok":true,"data":{"users":[]}}' });
  expect([r.out, r.err, r.code]).toEqual([groups(), "progress\n", 0]);
});

test("other formats: stdout untouched, match named on stderr", async () => {
  const r = await shim([...SAMPLE, "--format", "table"]);
  expect([r.out, r.code]).toEqual([groups(), 0]);
  expect(r.err).toContain("示例甲 oc_p2p1");
});

test("contact lookup failing or hanging leaves the result alone and points to the command", async () => {
  const failed = await shim(SAMPLE, { contact: "boom", contactCode: 3 });
  expect([failed.out, failed.code]).toEqual([groups(), 0]);
  expect(failed.err).toContain("contact +search-user");
  const hung = await shim(SAMPLE, { contactSleep: 8 });
  expect([hung.out, hung.code]).toEqual([groups(), 0]);
  expect(hung.ms).toBeLessThan(6000);
}, 15000);

test("a login without the contact permission is asked once, until the next auth command", async () => {
  const [first, second, , afterLogin] = await shimAll([SAMPLE, SAMPLE, ["auth", "login"], SAMPLE], { contact: NO_SCOPE, contactCode: 3 });
  expect([first.out, first.code]).toEqual([groups(), 0]);
  expect(first.err).toContain("contact:user:search");
  expect([second.out, second.err, second.contactArgs]).toEqual([groups(), "progress\n", null]);
  expect(afterLogin.contactArgs).not.toBeNull();
});

test("chat-search failing: its output and exit code, no extra hint", async () => {
  const r = await shim(SAMPLE, { chat: '{"ok":false}\n', chatCode: 4 });
  expect([r.out, r.err, r.code]).toEqual(['{"ok":false}\n', "progress\n", 4]);
});

test("bot identity: never adds chats", async () => {
  const explicit = await shim([...CS, "--as", "bot", "--query", "sample"], { chat: groups("bot") });
  expect([explicit.out, explicit.contactArgs]).toEqual([groups("bot"), null]);
  const byDefault = await shim([...CS, "--query", "sample"], { chat: groups("bot") });
  expect([byDefault.out, byDefault.err]).toEqual([groups("bot"), "progress\n"]);
});

test("a long page is not cut off, and other commands don't look up contacts", async () => {
  const big = groups("user", 5000);
  expect(JSON.parse((await shim([...CS, "--query", "sample"], { chat: big })).out).data.chats.length).toBe(5000);
  const other = await shim(["im", "+chat-list", "--as", "user"]);
  expect([other.out, other.contactArgs]).toEqual([groups(), null]);
});
