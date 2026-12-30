// Transparent lark-cli wrapper. Installed as ~/.local/bin/lark-cli (ahead of the real one on PATH).
// Everything is passed straight through to the REAL lark-cli. Only when an `im +messages-send`
// to an EXTERNAL target fails with a cross-tenant / external error (230038/230027/232033) do we
// retry the SAME text via the gateway, then print a lark-cli-shaped success. Anything we can't
// safely re-resolve prints the original error untouched.
// `im +chat-search` as the user also gets the matching 1:1 chats (see chat-search.ts).
import { nativeCli, findRealLarkCli, runLarkCli, externalErrorCode } from "./larkcli.ts";
import { forgetNoScope, planChatSearch, runChatSearch } from "./chat-search.ts";
import { getCookie, sendToChat, chatInfoByOc } from "./send.ts";

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}
function identity(args: string[]): string { return flag(args, "--as") ?? "user"; }

// text to resend, or null if this send isn't plain text (we only fall back for text)
function extractText(args: string[]): string | null {
  const t = flag(args, "--text");
  if (t != null) return t;
  const mt = flag(args, "--msg-type");
  const content = flag(args, "--content");
  if (content != null && (mt == null || mt === "text")) {
    try { const j = JSON.parse(content); if (typeof j?.text === "string") return j.text; } catch {}
  }
  return null;
}

export async function runShim(args: string[], selfDir: string): Promise<number> {
  const launcher = findRealLarkCli(selfDir);
  if (!launcher) { process.stderr.write("lark-use shim: 找不到真正的 lark-cli（请确认它已安装且在 PATH 上）\n"); return 127; }
  const real = nativeCli(launcher, args[0]);

  if (args[0] === "im" && args[1] === "+chat-search") {
    const plan = planChatSearch(args);
    if (plan) return await runChatSearch(real, args, plan);
  }

  const isSend = args[0] === "im" && args[1] === "+messages-send";
  if (!isSend) {
    // transparent passthrough, inherit stdio, zero interference
    const p = Bun.spawn([real, ...args], { stdin: "inherit", stdout: "inherit", stderr: "inherit" });
    const code = await p.exited;
    if (args[0] === "auth" || args[0] === "config" || args[0] === "profile") forgetNoScope();
    return code;
  }

  // capture send output so we can detect an external-target failure
  const r = await runLarkCli(real, args);
  const code = externalErrorCode(r.stdout) ?? externalErrorCode(r.stderr);
  if (code == null) { process.stdout.write(r.stdout); process.stderr.write(r.stderr); return r.code; }

  // external failure -> try the gateway. Only text, only resolvable groups.
  const text = extractText(args);
  const chatId = flag(args, "--chat-id");
  const userId = flag(args, "--user-id");
  const hint = (why: string) => { process.stdout.write(r.stdout); process.stderr.write("lark-use: 未自动降级（" + why + "）\n" + r.stderr); return r.code; };

  if (text == null) return hint("只支持纯文本自动降级，这条不是纯文本");
  if (userId) return hint("对外部个人（--user-id）暂不支持按 open_id 自动解析；请用 lark-use send-person --name，或走群");
  if (!chatId) return hint("没有 --chat-id");

  try {
    const info = await chatInfoByOc(chatId, identity(args), selfDir);
    if (info?.mode === "p2p") return hint("对外部个人单聊暂不支持自动降级；请用 lark-use send-person --name，或走群");
    const sent = await sendToChat(chatId, text, getCookie(), identity(args), selfDir);
    process.stdout.write(JSON.stringify({ ok: true, via: "lark-cli-ext" /* read by other programs: stays the old name */, data: { message_id: sent.messageId, chat_id: chatId }, _fallback: { code } }) + "\n");
    return 0;
  } catch (e) {
    return hint("网关发送失败：" + (e as Error).message);
  }
}
