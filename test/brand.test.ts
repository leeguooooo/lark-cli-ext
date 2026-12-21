import { expect, test } from "bun:test";
import { brandFromLarkCliConfig, configuredBrand, gatewayFor, parseBrand } from "../src/brand.ts";

test("brand comes from LARK_EXT_BRAND, then lark-cli config", () => {
  expect(parseBrand(" Feishu ")).toBe("feishu");
  expect(parseBrand("x")).toBeNull();
  expect(brandFromLarkCliConfig({ brand: "feishu" })).toBe("feishu");
  expect(brandFromLarkCliConfig({ apps: [{ brand: "lark" }, { brand: "lark" }] })).toBe("lark");
  expect(brandFromLarkCliConfig({ apps: [{ brand: "lark" }, { brand: "feishu" }] })).toBeNull();
  expect(configuredBrand({ LARK_EXT_BRAND: "feishu", LARKSUITE_CLI_CONFIG_DIR: "/nonexistent" })).toBe("feishu");
  expect(configuredBrand({ LARKSUITE_CLI_CONFIG_DIR: "/nonexistent" })).toBeNull();
});

test("gateway follows the brand unless LARK_EXT_GATEWAY is set", () => {
  expect(gatewayFor("feishu", {})).toBe("https://internal-api-lark-api.feishu.cn/im/gateway/");
  expect(gatewayFor("lark", {})).toBe("https://internal-api-lark-api-jp.larksuite.com/im/gateway/");
  expect(gatewayFor("feishu", { LARK_EXT_GATEWAY: "https://x/im/gateway/" })).toBe("https://x/im/gateway/");
});
