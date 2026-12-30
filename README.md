# lark-use

原名 lark-cli-ext。旧命令 `lark-cli-ext`、已装的 lark-cli 外壳、配置和缓存都照常可用，已经装了的不用做任何事。

lark-cli 拓展插件：让 `lark-cli` 能给**外部的人**和**外部群**发消息、建外部群——这些飞书开放接口不允许（230038 跨企业单聊、230027 外部群、232033 建外部群）。

本工具不走开放接口，而是走飞书网页版的内部网关，用你本机 Chrome 里已登录的飞书 cookie，**不需要开着浏览器页面**。

> **操作前先核对账号和收件人。** 消息、建群和解散群都会影响真实会话。只在组织允许的范围内使用。发送结果不明确时，先在客户端核对消息记录，避免重复发送。反馈问题时请移除登录凭据、会话标识和消息正文。

[飞书与 Lark 的区别](#飞书和-lark) · [限制](#限制) · [升级说明](#升级)

## 原理

- 发送：`POST .../im/gateway/`，protobuf `PutMessageRequest`（cmd 5），cookie 鉴权。
- 解散群：`PatchGroupChatRequest`（cmd 72，`isDissolved=true`）——解散不是独立命令，是给群打补丁。
- 登录态：从 Chrome 的 cookie 库读出并解密（macOS 走钥匙串，第一次会弹授权框，点「允许」）。
- 会话 ID：网关只认内部数字 ID，`ou_`/`oc_` 不可用。人和群一律先按显示名搜到数字 ID（结果缓存）。

## 安装

```
curl -fsSL https://raw.githubusercontent.com/leeguooooo/lark-use/main/install.sh | sh
```

装到 `~/.local/bin`：主程序 `lark-use`，`lark-cli-ext` 是指向它的链接。没有 lark-cli 时会一并装上，并装好 lark-cli 外壳。

## 用法

```
lark-use doctor                                   # 检查登录态和网关
lark-use send-person --name <姓名> --text <...>    # 给外部的人发（本人能看到的单聊）
lark-use send-group  --name <群名> --text <...>    # 给外部群发
lark-use send        --numeric <id> --text <...>  # 给已知内部数字会话ID发
lark-use send-chat   --chat <oc_...|数字ID> --text <...>  # 给已知会话（oc_ 群会自动解析）发
lark-use create-group --name <群名> --members 名1,名2
lark-use disband-group --chat <oc_...|数字ID>     # 解散你拥有的群（仅群聊）
lark-use search      --query <关键词>
```

### @ 人和回复（send / send-chat）

```
# 真正的 @（对方收到提醒）：名字 / ou_ / 数字ID，可重复或逗号分隔
lark-use send-chat --chat oc_xxx --text "请看一下 @张三" --mention 张三
lark-use send-chat --chat oc_xxx --text "请看一下" --mention ou_xxx,7546...   # 正文没写 @名字 的放最前
lark-use send-chat --chat oc_xxx --text '<at user_id="ou_xxx">张三</at> 请看一下'  # 正文里的 <at> 标签也会变成真正的 @

# 回复某条消息：om_ 自动换成内部数字ID（给 om_ 时可以不写 --chat）
lark-use send-chat --reply-to om_xxx --text "收到"
lark-use send-chat --chat oc_xxx --reply-to om_xxx --text "收到" --thread   # 回复进话题（默认是引用回复）
lark-use send --numeric <会话ID> --root <数字ID> --parent <数字ID> --text "..."
```

- @ 的写法：消息里放 AT 元素（`AtProperty{userId, "@名字"}`）并把对方数字ID放进 `PutMessageRequest.atUserIdList`（字段 14），服务端据此提醒。
- `--mention` 的名字先在本群成员里精确匹配（cmd 44），找不到再全局搜索；ou_ 先经开放接口换成名字。
- 回复对象是一条回复时，root 沿用它的根消息。om_ → 数字ID：`lark-cli im +messages-mget` 拿到会话位置，再用 cmd 43 按位置取内部消息。

### 按名字找私聊（装了 lark-cli 外壳时）

`lark-cli im +chat-search` 只搜群，按同事的英文名搜不到你们的私聊。以用户身份搜关键词时，外壳会同时查一次 `contact +search-user`，把匹配的私聊放进 `data.p2p_chats`：

```
lark-cli im +chat-search --as user --query sample --format json
# data.chats      原来的群结果，不变
# data.p2p_chats  匹配的私聊：chat_id、name、open_id、enterprise_email、match_segments（没有匹配时不出现）
```

- `--jq` 和 table / csv 等格式的标准输出不变，有匹配的私聊时在 stderr 提示一行（这些写法要明写 `--as user`）。
- 机器人身份不查。带群筛选（`--member-ids`、`--search-types`、`--chat-modes`、`--is-manager`、`--exclude-muted`、`--disable-search-by-user`）、用 `--page-token` 翻页或关键词超过 50 字时也不查。
- 两个查询同时跑，群结果出来后最多再等 1.5 秒。联系人没查成时原结果照常输出，stderr 提示改用 `contact +search-user`。
- 登录没有 `contact:user:search` 权限时，提示一次后一天内不再查；通过外壳运行 `auth`、`config` 或 `profile` 命令后会重新查。

## 升级

```
lark-use upgrade           # 升级到最新版（原地替换当前这份二进制）
lark-use upgrade --check   # 只看有没有新版
lark-use upgrade --json    # 同上，JSON 输出（use 管理器读这个）
```

升级只换 lark-use 自己：不装 lark-cli，也不新装 lark-cli 外壳（已装的外壳照常可用）。每天最多查一次新版，有新版时在 stderr 打一行提示；`LARK_USE_NO_UPDATE_CHECK=1`（旧名 `LARK_CLI_EXT_NO_UPDATE_CHECK=1` 也认）或 `USE_NO_UPDATE_CHECK=1` 关掉。0.3.0 及更早的版本没有 `upgrade`，重跑一次上面的安装命令即可。

从 0.5.x 升级用原来的 `lark-cli-ext upgrade`，升完就有 `lark-use`。缓存目录 `~/.lark-cli-ext` 和 `LARK_EXT_*` 环境变量沿用旧名。

从旧版升级且已启用外壳的用户，可再运行一次 `lark-use shim install`。新版外壳会按当前 PATH 查找 npm 安装的 lark-cli，普通命令直接运行其二进制文件。安装向导和首次下载仍由 npm 入口处理。

## 飞书和 Lark

飞书（feishu.cn）和 Lark（larksuite.com）都支持，按下面的顺序决定用哪个：

1. 环境变量 `LARK_EXT_BRAND=feishu` 或 `lark`；
2. 否则跟 lark-cli 登录时选的品牌（`~/.lark-cli/config.json` 的 `brand`）；
3. 都没有时看 Chrome 里哪个域名有登录态（都有时用 Lark）。

登录 cookie 从对应域名读，网关也跟着换：飞书是 `internal-api-lark-api.feishu.cn`，Lark 默认是日本租户的 `internal-api-lark-api-jp.larksuite.com`。其它 Lark 区域用 `LARK_EXT_GATEWAY` 指定。`lark-use doctor` 会打印当前品牌和网关。

## 限制

- 目前仅 macOS + Chrome。
- 飞书网页内部接口，无文档，飞书改版可能需要跟进。
- cookie 过期需在 Chrome 里重新登录飞书网页版。

## 构建

```
bun run build    # 产出 dist/lark-use 单文件二进制
```

## 维护

- 仓库原名 lark-cli-ext。**不要再建叫 `leeguooooo/lark-cli-ext` 的仓库**，GitHub 对旧地址的跳转会因此失效，旧版本的升级和以前的安装命令就断了。
- 发版时 `lark-use-*` 和 `lark-cli-ext-*` 两套安装包都要传，旧版本按旧文件名下载。
- 外壳标记 `# lark-cli-ext shim` 和 `~/.lark-cli-ext` 目录不能改，已装的外壳和式神靠它们识别。
