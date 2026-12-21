import { encodePacket, decodePacket, uuid, type PacketResp } from "./packet.ts";
import { toBytes } from "./wire.ts";
import { activeBrand, gatewayFor } from "./brand.ts";

// Host per brand (src/brand.ts): Lark JP tenant by default, feishu.cn for Feishu. Override with LARK_EXT_GATEWAY.

export interface GatewayOpts { cookie: string; gateway?: string; webVersion?: string; }

export async function callGateway(
  cmd: number,
  cmdVersion: string,
  payload: number[],
  opts: GatewayOpts,
  cid: string = uuid(),
): Promise<PacketResp> {
  const body = encodePacket(cmd, payload, cid);
  const gw = opts.gateway ?? gatewayFor(activeBrand());
  const res = await fetch(gw, {
    method: "POST",
    headers: {
      "content-type": "application/x-protobuf",
      "x-Source": "web",
      "x-command": String(cmd),
      "x-web-version": opts.webVersion ?? "3.9.32",
      "x-command-version": cmdVersion,
      "X-AppID": "0",
      "X-Request-Id": cid,
      "locale": "zh_CN",
      "cookie": opts.cookie,
    },
    body: toBytes([...body]),
  });
  if (!res.ok) throw new Error("网关返回 HTTP " + res.status + "（登录态可能过期，或该租户网关地址不同，设 LARK_EXT_GATEWAY）");
  const buf = new Uint8Array(await res.arrayBuffer());
  return decodePacket(buf);
}
