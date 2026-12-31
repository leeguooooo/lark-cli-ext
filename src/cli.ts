#!/usr/bin/env bun
import { wrapper } from "./wrapper.ts";
import { getCookie, sendText, createGroup, createGroupByNames, resolveUserByName, resolveGroupByName, p2pChatForUser, search, resolveChat, disbandChat, buildSegments, resolveReply, type ReplyTarget } from "./send.ts";
import type { PutOpts } from "./packet.ts";
import { readLarkCookies } from "./cookies.ts";
import { gatewayFor } from "./brand.ts";
import { runShim } from "./shim.ts";
import { findRealLarkCli } from "./larkcli.ts";
import { cmdUpgrade, maybeNotice, runUpdateCheck, UPDATE_CHECK_COMMAND } from "./upgrade.ts";
import { stablePath } from "./stable-path.ts";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { chmodSync, writeFileSync, existsSync, readFileSync, unlinkSync, mkdirSync, realpathSync } from "node:fs";

const VERSION = "0.6.1";
const SHIM_DIR = join(homedir(), ".local", "bin");
const SHIM_PATH = join(SHIM_DIR, "lark-cli");
// Written into every installed wrapper, and Shikigami looks for this exact text: it keeps the tool's old name.
const SHIM_MARK = "# lark-cli-ext shim";
function selfBin(): string { try { return stablePath(realpathSync(process.execPath)); } catch { return process.execPath; } }

function arg(flag: string): string | undefined {
  const i = process.argv.indexOf(flag);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
/** every value of a repeatable flag, comma-split: --mention a --mention b,c -> [a,b,c] */
function argAll(flag: string): string[] {
  const vals: string[] = [];
  process.argv.forEach((a, i) => { if (a === flag && process.argv[i + 1] != null) vals.push(...process.argv[i + 1].split(",")); });
  return vals.map((s) => s.trim()).filter(Boolean);
}
const has = (flag: string) => process.argv.includes(flag);
function out(obj: unknown) { process.stdout.write(JSON.stringify(obj) + "\n"); }
function fail(msg: string, code = 1): never { out({ ok: false, error: msg }); process.exit(code); }

const cmd = process.argv[2];

// Hidden: invoked by the installed ~/.local/bin/lark-cli wrapper.
if (cmd === "__shim") {
  const code = await runShim(process.argv.slice(3), SHIM_DIR);
  process.exit(code);
}

if (cmd === UPDATE_CHECK_COMMAND) { await runUpdateCheck(); process.exit(0); }
if (cmd === "upgrade") process.exit(await cmdUpgrade(VERSION, { check: has("--check"), json: has("--json") }));
// Compiled binary: execPath is lark-use itself; from source, bun plus the script.
maybeNotice(VERSION, cmd, /^bun(\.exe)?$/i.test(process.execPath.split("/").pop() ?? "") ? [process.execPath, process.argv[1]] : [process.execPath]);

try {
  const cookie = () => getCookie();
  switch (cmd) {
    case "doctor": {
      const ck = readLarkCookies();
      out({ ok: true, platform: process.platform, brand: ck.brand, profile: ck.profile, cookies: ck.names, gateway: gatewayFor(ck.brand) });
      break;
    }
    case "search": {                     // --query <text>
      const q = arg("--query"); if (!q) fail("用法: lark-use search --query <关键词>");
      out({ ok: true, results: await search(q, cookie()) });
      break;
    }
    case "resolve-user": {               // --name <display name>  -> numeric user id
      const name = arg("--name"); if (!name) fail("用法: lark-use resolve-user --name <姓名>");
      out({ ok: true, numericUserId: await resolveUserByName(name, cookie()) });
      break;
    }
    case "resolve-group": {              // --name <group name> -> numeric chat id
      const name = arg("--name"); if (!name) fail("用法: lark-use resolve-group --name <群名>");
      out({ ok: true, numericChatId: await resolveGroupByName(name, cookie()) });
      break;
    }
    case "send":                         // --numeric <internal chat id> --text [--mention ..] [--reply-to om_|mid] [--root --parent] [--thread]
    case "send-chat": {                  // --chat <oc_...|numeric> --text  (same options; --chat optional with --reply-to om_)
      const text = arg("--text"); const as = arg("--as") ?? "user";
      const chatRef = cmd === "send" ? arg("--numeric") : arg("--chat");
      const replyTo = arg("--reply-to"); const root = arg("--root"); const parent = arg("--parent");
      if (text == null || (!chatRef && !replyTo?.startsWith("om_")))
        fail(cmd === "send" ? "用法: lark-use send --numeric <内部数字会话ID> --text <内容> [--mention ...] [--reply-to ...]"
                            : "用法: lark-use send-chat --chat <oc_...|数字ID> --text <内容> [--mention ...] [--reply-to om_...]");
      const ck = cookie();
      let reply: ReplyTarget | undefined; let numericChatId: string;
      if (replyTo) { reply = await resolveReply(replyTo, chatRef, ck, as); numericChatId = reply.numericChatId; }
      else numericChatId = await resolveChat(chatRef!, ck, as);
      const opts: PutOpts | undefined = reply ? { rootId: root ?? reply.rootId, parentId: parent ?? reply.parentId }
        : (root || parent) ? { rootId: root ?? parent, parentId: parent ?? root } : undefined;
      if (opts && has("--thread")) opts.replyInThread = true;
      const chatOc = reply?.chatOc ?? (chatRef?.startsWith("oc_") ? chatRef : undefined);
      const { segments, mentions } = await buildSegments(text!, argAll("--mention"), { cookie: ck, numericChatId, chatOc, as });
      const r = await sendText(numericChatId, segments, ck, opts);
      out({ ok: true, data: { message_id: r.messageId, chat_id: r.numericChatId }, ...r,
        ...(mentions.length ? { mentions } : {}), ...(opts ? { reply: { rootId: opts.rootId, parentId: opts.parentId, thread: !!opts.replyInThread } } : {}) });
      break;
    }
    case "send-person": {                // --name <display name> --text   (external person, canonical p2p)
      const name = arg("--name"); const text = arg("--text");
      if (!name || text == null) fail("用法: lark-use send-person --name <姓名> --text <内容>");
      const ck = cookie();
      const numericUser = await resolveUserByName(name, ck);
      const chat = await p2pChatForUser(numericUser, ck);
      { const r = await sendText(chat, text, ck); out({ ok: true, data: { message_id: r.messageId, chat_id: r.numericChatId }, ...r }); }
      break;
    }
    case "disband-group": {              // --chat <oc_...|numeric>   (dissolve a group you own; groups only)
      const ref = arg("--chat"); const as = arg("--as") ?? "user";
      if (!ref) fail("用法: lark-use disband-group --chat <oc_...|数字ID>");
      { const r = await disbandChat(ref!, cookie(), as); out({ ok: true, data: { chat_id: r.numericChatId, dissolved: true }, ...r }); }
      break;
    }
    case "send-group": {                 // --name <group name> --text
      const name = arg("--name"); const text = arg("--text");
      if (!name || text == null) fail("用法: lark-use send-group --name <群名> --text <内容>");
      const ck = cookie();
      const chat = await resolveGroupByName(name, ck);
      { const r = await sendText(chat, text, ck); out({ ok: true, data: { message_id: r.messageId, chat_id: r.numericChatId }, ...r }); }
      break;
    }
    case "create-group": {               // --name <group name> --members "名1,名2"  (resolves names -> numeric)
      const name = arg("--name"); const members = (arg("--members") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
      if (!name || !members.length) fail("用法: lark-use create-group --name <群名> --members 名1,名2");
      out({ ok: true, ...(await createGroupByNames(name, members, cookie())) });
      break;
    }
    case "create-group-ids": {           // --name --members-numeric 7xxxx,7yyyy
      const name = arg("--name"); const ids = (arg("--members-numeric") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
      if (!name || !ids.length) fail("用法: lark-use create-group-ids --name <群名> --members-numeric 数字ID1,数字ID2");
      out({ ok: true, numericChatId: await createGroup(name, ids, cookie()) });
      break;
    }
    case "shim": {
      const sub = process.argv[3];
      if (sub === "install") {
        mkdirSync(SHIM_DIR, { recursive: true });
        if (existsSync(SHIM_PATH) && !readFileSync(SHIM_PATH, "utf8").includes(SHIM_MARK))
          fail("~/.local/bin/lark-cli 已存在且不是本工具的外壳，没覆盖。请先处理它。");
        writeFileSync(SHIM_PATH, wrapper(selfBin(), SHIM_MARK));
        chmodSync(SHIM_PATH, 0o755);
        const real = findRealLarkCli(SHIM_DIR);
        const pathDirs = (process.env.PATH ?? "").split(":");
        const order = pathDirs.indexOf(SHIM_DIR) >= 0 && real ? pathDirs.indexOf(SHIM_DIR) < pathDirs.indexOf(dirname(real)) : null;
        out({ ok: true, installed: SHIM_PATH, realLarkCli: real, shimAheadOnPath: order,
          note: order === false ? "⚠️ PATH 里 ~/.local/bin 排在真实 lark-cli 之后，外壳不会生效，请把 ~/.local/bin 提前" : undefined });
      } else if (sub === "uninstall") {
        if (existsSync(SHIM_PATH) && readFileSync(SHIM_PATH, "utf8").includes(SHIM_MARK)) { unlinkSync(SHIM_PATH); out({ ok: true, removed: SHIM_PATH }); }
        else out({ ok: true, removed: null, note: "没有本工具安装的外壳" });
      } else if (sub === "status") {
        const installed = existsSync(SHIM_PATH) && readFileSync(SHIM_PATH, "utf8").includes(SHIM_MARK);
        out({ ok: true, installed, shimPath: installed ? SHIM_PATH : null, realLarkCli: findRealLarkCli(SHIM_DIR) });
      } else fail("用法: lark-use shim <install|uninstall|status>");
      break;
    }
    case "version": case "--version": case "-v":
      out({ ok: true, name: "lark-use", version: VERSION });
      break;
    default:
      process.stdout.write([
        "lark-use（原名 lark-cli-ext，旧命令照常可用）— lark-cli 拓展插件：给外部的人/外部群发消息、建外部群（走飞书网页内部网关，用本机 Chrome 登录态，不开浏览器）",
        "",
        "  lark-use doctor                                   检查登录态和网关",
        "  lark-use send-person --name <姓名> --text <...>    给外部的人发（解析到本人能看到的单聊）",
        "  lark-use send-group  --name <群名> --text <...>    给外部群发",
        "  lark-use send        --numeric <id> --text <...>  给已知内部数字会话ID发",
        "  lark-use send-chat   --chat <oc_...|数字ID> --text <...>   给已知会话发（oc_ 群自动解析）",
        "      send / send-chat 可选：",
        "        --mention <名字|ou_...|数字ID>   真正的 @（对方收到提醒），可重复或逗号分隔；正文里写了「@名字」就地替换，否则放最前",
        "                                        正文里的 <at user_id=\"ou_…\">名字</at> 也会变成真正的 @",
        "        --reply-to <om_...|数字消息ID>   回复某条消息（om_ 自动换成内部ID；send-chat 给 om_ 时可省略 --chat）",
        "        --root <数字ID> --parent <数字ID>  直接指定回复的根/父消息   --thread  回复进话题（默认是引用回复）",
        "  lark-use disband-group --chat <oc_...|数字ID>        解散你拥有的群",
        "  lark-use upgrade [--check|--json]                 升级到最新版（--check / --json 只查不改）",
        "  lark-use create-group --name <群名> --members 名1,名2   建（外部）群，自动把名字解析成成员",
        "  lark-use search      --query <关键词>              搜人/群，拿数字ID",
        "  lark-use resolve-user/--group --name <...>        只解析数字ID",
        "",
        "说明：网关只认内部数字ID，ou_/oc_ 不可用。人和群一律先按「显示名字」搜到数字ID再用（结果会缓存）。",
      ].join("\n"));
  }
} catch (e) { fail((e as Error).message); }
