import { keccak256, toBytes } from "viem";
import { describe, expect, it } from "vitest";
import { CowAppDataService } from "./cowAppDataService";
import { pollFundsHook } from "@/lib/cowShed";

const NONCE = `0x${"01".repeat(32)}` as const;

describe("CowAppDataService.create", () => {
  it("embeds pre-hooks in the CoW metadata.hooks schema", () => {
    const hook = pollFundsHook(`0x${"ab".repeat(32)}`);
    const appData = CowAppDataService.create({ nonce: NONCE, preHooks: [hook] });

    expect(appData.document.metadata).toEqual({ hooks: { pre: [hook] } });
    expect(JSON.parse(appData.fullAppData).metadata.hooks.pre[0]).toEqual({
      target: hook.target,
      callData: hook.callData,
      gasLimit: "350000",
    });
    expect(appData.appDataHash).toBe(keccak256(toBytes(appData.fullAppData)));
  });

  it("keeps empty metadata without hooks", () => {
    expect(CowAppDataService.create({ nonce: NONCE }).document.metadata).toEqual({});
    expect(CowAppDataService.create({ nonce: NONCE, preHooks: [] }).document.metadata).toEqual({});
  });
});
