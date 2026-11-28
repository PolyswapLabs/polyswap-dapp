import type { Address, Hex } from "viem";
import { describe, expect, it } from "vitest";
import { detectAccountKind, isEoaCode } from "./accountKind";

const ADDRESS: Address = "0x1111111111111111111111111111111111111111";
const DELEGATED: Hex = `0xef0100${"ab".repeat(20)}`;

describe("isEoaCode", () => {
  it.each([
    [undefined, true],
    ["0x", true],
    [DELEGATED, true],
    [`0xef0100${"ab".repeat(21)}`, false],
    ["0x6080604052", false],
  ] as const)("%s → %s", (code, expected) => {
    expect(isEoaCode(code)).toBe(expected);
  });
});

describe("detectAccountKind", () => {
  const client = (code: Hex | undefined, isSafe: boolean) => ({
    getCode: async () => code,
    readContract: (async () => {
      if (!isSafe) throw new Error("execution reverted");
      return 1n;
    }) as never,
  });

  it("treats plain and EIP-7702 delegated EOAs as EOAs", async () => {
    expect(await detectAccountKind(client(undefined, false), ADDRESS)).toBe("eoa");
    expect(await detectAccountKind(client(DELEGATED, false), ADDRESS)).toBe("eoa");
  });

  it("recognises Safes and rejects other smart accounts", async () => {
    expect(await detectAccountKind(client("0x6080", true), ADDRESS)).toBe("safe");
    expect(await detectAccountKind(client("0x6080", false), ADDRESS)).toBe("unsupported");
  });
});
