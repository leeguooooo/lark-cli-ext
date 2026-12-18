#!/usr/bin/env bun
import { getCookie, sendText, createGroup, createGroupByNames, resolveUserByName, resolveGroupByName, p2pChatForUser, search, sendToChat, disbandChat } from "./send.ts";
import { readLarkCookies } from "./cookies.ts";
import { runShim } from "./shim.ts";
import { findRealLarkCli } from "./larkcli.ts";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { chmodSync, writeFileSync, existsSync, readFileSync, unlinkSync, mkdirSync, realpathSync } from "node:fs";

const SHIM_DIR = join(homedir(), ".local", "bin");
const SHIM_PATH = join(SHIM_DIR, "lark-cli");
const SHIM_MARK = "# lark-cli-ext shim";
function selfBin(): string { try { return realpathSync(process.execPath); } catch { return process.execPath; } }

function arg(flag: string): string | undefined {
  const i = process.argv.indexOf(flag);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
function out(obj: unknown) { process.stdout.write(JSON.stringify(obj) + "\n"); }
function fail(msg: string, code = 1): never { out({ ok: false, error: msg }); process.exit(code); }

const cmd = process.argv[2];

// Hidden: invoked by the installed ~/.local/bin/lark-cli wrapper.
if (cmd === "__shim") {
  const code = await runShim(process.argv.slice(3), SHIM_DIR);
  process.exit(code);
}

try {
  const cookie = () => getCookie();
  switch (cmd) {
    case "doctor": {
      const ck = readLarkCookies();
      out({ ok: true, platform: process.platform, profile: ck.profile, cookies: ck.names, gateway: process.env.LARK_EXT_GATEWAY ?? "default(jp)" });
      break;
    }
    case "search": {                     // --query <text>
      const q = arg("--query"); if (!q) fail("用法: lark-cli-ext search --query <关键词>");
      out({ ok: true, results: await search(q, cookie()) });
      break;
    }
    case "resolve-user": {               // --name <display name>  -> numeric user id
      const name = arg("--name"); if (!name) fail("用法: lark-cli-ext resolve-user --name <姓名>");
      out({ ok: true, numericUserId: await resolveUserByName(name, cookie()) });
      break;
    }
    case "resolve-group": {              // --name <group name> -> numeric chat id
      const name = arg("--name"); if (!name) fail("用法: lark-cli-ext resolve-group --name <群名>");
      out({ ok: true, numericChatId: await resolveGroupByName(name, cookie()) });
      break;
    }
    case "send": {                       // --numeric <internal chat id> --text [--root <mid> --parent <mid>]
      const numeric = arg("--numeric"); const text = arg("--text");
      if (!numeric || text == null) fail("用法: lark-cli-ext send --numeric <内部数字会话ID> --text <内容>");
      const root = arg("--root"); const parent = arg("--parent");
      const r = await sendText(numeric, text, cookie(), root && parent ? { rootId: root, parentId: parent } : undefined);
      out({ ok: true, data: { message_id: r.messageId, chat_id: r.numericChatId }, ...r });
      break;
    }
    case "send-person": {                // --name <display name> --text   (external person, canonical p2p)
      const name = arg("--name"); const text = arg("--text");
      if (!name || text == null) fail("用法: lark-cli-ext send-person --name <姓名> --text <内容>");
      const ck = cookie();
      const numericUser = await resolveUserByName(name, ck);
      const chat = await p2pChatForUser(numericUser, ck);
      { const r = await sendText(chat, text, ck); out({ ok: true, data: { message_id: r.messageId, chat_id: r.numericChatId }, ...r }); }
      break;
    }
    case "send-chat": {                  // --chat <oc_...|numeric> --text   (resolves oc_ groups)
      const ref = arg("--chat"); const text = arg("--text"); const as = arg("--as") ?? "user";
      if (!ref || text == null) fail("用法: lark-cli-ext send-chat --chat <oc_...|数字ID> --text <内容>");
      { const r = await sendToChat(ref, text, cookie(), as); out({ ok: true, data: { message_id: r.messageId, chat_id: r.numericChatId }, ...r }); }
      break;
    }
    case "disband-group": {              // --chat <oc_...|numeric>   (dissolve a group you own; groups only)
      const ref = arg("--chat"); const as = arg("--as") ?? "user";
      if (!ref) fail("用法: lark-cli-ext disband-group --chat <oc_...|数字ID>");
      { const r = await disbandChat(ref!, cookie(), as); out({ ok: true, data: { chat_id: r.numericChatId, dissolved: true }, ...r }); }
      break;
    }
    case "send-group": {                 // --name <group name> --text
      const name = arg("--name"); const text = arg("--text");
      if (!name || text == null) fail("用法: lark-cli-ext send-group --name <群名> --text <内容>");
      const ck = cookie();
      const chat = await resolveGroupByName(name, ck);
      { const r = await sendText(chat, text, ck); out({ ok: true, data: { message_id: r.messageId, chat_id: r.numericChatId }, ...r }); }
      break;
    }
    case "create-group": {               // --name <group name> --members "名1,名2"  (resolves names -> numeric)
      const name = arg("--name"); const members = (arg("--members") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
      if (!name || !members.length) fail("用法: lark-cli-ext create-group --name <群名> --members 名1,名2");
      out({ ok: true, ...(await createGroupByNames(name, members, cookie())) });
      break;
    }
    case "create-group-ids": {           // --name --members-numeric 7xxxx,7yyyy
      const name = arg("--name"); const ids = (arg("--members-numeric") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
      if (!name || !ids.length) fail("用法: lark-cli-ext create-group-ids --name <群名> --members-numeric 数字ID1,数字ID2");
      out({ ok: true, numericChatId: await createGroup(name, ids, cookie()) });
      break;
    }
    case "shim": {
      const sub = process.argv[3];
      if (sub === "install") {
        mkdirSync(SHIM_DIR, { recursive: true });
        if (existsSync(SHIM_PATH) && !readFileSync(SHIM_PATH, "utf8").includes(SHIM_MARK))
          fail("~/.local/bin/lark-cli 已存在且不是本工具的外壳，没覆盖。请先处理它。");
        writeFileSync(SHIM_PATH, "#!/bin/sh\n" + SHIM_MARK + "\nexec " + JSON.stringify(selfBin()) + " __shim \"$@\"\n");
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
      } else fail("用法: lark-cli-ext shim <install|uninstall|status>");
      break;
    }
    case "version": case "--version": case "-v":
      out({ ok: true, name: "lark-cli-ext", version: "0.1.1" });
      break;
    default:
      process.stdout.write([
        "lark-cli 拓展插件 — 给外部的人/外部群发消息、建外部群（走飞书网页内部网关，用本机 Chrome 登录态，不开浏览器）",
        "",
        "  lark-cli-ext doctor                                   检查登录态和网关",
        "  lark-cli-ext send-person --name <姓名> --text <...>    给外部的人发（解析到本人能看到的单聊）",
        "  lark-cli-ext send-group  --name <群名> --text <...>    给外部群发",
        "  lark-cli-ext send        --numeric <id> --text <...>  给已知内部数字会话ID发（可加 --root/--parent 回复）",
        "  lark-cli-ext create-group --name <群名> --members 名1,名2   建（外部）群，自动把名字解析成成员",
        "  lark-cli-ext search      --query <关键词>              搜人/群，拿数字ID",
        "  lark-cli-ext resolve-user/--group --name <...>        只解析数字ID",
        "",
        "说明：网关只认内部数字ID，ou_/oc_ 不可用。人和群一律先按「显示名字」搜到数字ID再用（结果会缓存）。",
      ].join("\n"));
  }
} catch (e) { fail((e as Error).message); }
