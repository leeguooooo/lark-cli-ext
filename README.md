# lark-cli 拓展插件（lark-cli-ext）

让 `lark-cli` 能给**外部的人**和**外部群**发消息、建外部群——这些飞书开放接口不允许（230038 跨企业单聊、230027 外部群、232033 建外部群）。

本工具不走开放接口，而是走飞书网页版的内部网关，用你本机 Chrome 里已登录的飞书 cookie，**不需要开着浏览器页面**。

## 原理

- 发送：`POST .../im/gateway/`，protobuf `PutMessageRequest`（cmd 5），cookie 鉴权。
- 解散群：`PatchGroupChatRequest`（cmd 72，`isDissolved=true`）——解散不是独立命令，是给群打补丁。
- 登录态：从 Chrome 的 cookie 库读出并解密（macOS 走钥匙串，第一次会弹授权框，点「允许」）。
- 会话 ID：网关只认内部数字 ID，`ou_`/`oc_` 不可用。人和群一律先按显示名搜到数字 ID（结果缓存）。

## 用法

```
lark-cli-ext doctor                                   # 检查登录态和网关
lark-cli-ext send-person --name <姓名> --text <...>    # 给外部的人发（本人能看到的单聊）
lark-cli-ext send-group  --name <群名> --text <...>    # 给外部群发
lark-cli-ext send        --numeric <id> --text <...>  # 给已知内部数字会话ID发
lark-cli-ext send-chat   --chat <oc_...|数字ID> --text <...>  # 给已知会话（oc_ 群会自动解析）发
lark-cli-ext create-group --name <群名> --members 名1,名2
lark-cli-ext disband-group --chat <oc_...|数字ID>     # 解散你拥有的群（仅群聊）
lark-cli-ext search      --query <关键词>
```

## 限制

- 目前仅 macOS + Chrome。
- 飞书网页内部接口，无文档，飞书改版可能需要跟进。
- cookie 过期需在 Chrome 里重新登录飞书网页版。

## 构建

```
bun run build    # 产出 dist/lark-cli-ext 单文件二进制
```
