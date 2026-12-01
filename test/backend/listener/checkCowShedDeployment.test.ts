import assert from "node:assert/strict";
import { test } from "node:test";
import { checkCowShedDeployment } from "@/backend/listener/startup/checkCowShedDeployment";
import { COMPOSABLE_COW_POLLER, COW_SHED_FACTORY, cowShedAddress } from "@/shared/cowShed";

type Client = Parameters<typeof checkCowShedDeployment>[0];

const deployed: Client = {
  readContract: (async ({ functionName }: { functionName: string }) =>
    functionName === "COW_SHED_FACTORY"
      ? COW_SHED_FACTORY
      : cowShedAddress(COMPOSABLE_COW_POLLER)) as Client["readContract"],
};

test("a matching deployment passes without reporting anything", async () => {
  const reports: string[] = [];
  assert.equal(await checkCowShedDeployment(deployed, (check) => reports.push(check)), true);
  assert.deepEqual(reports, []);
});

test("a failed check is reported and does not stop the listener", async () => {
  for (const readContract of [
    // The RPC is down.
    async () => {
      throw new Error("connection refused");
    },
    // The poller is pinned to another factory.
    async () => "0x0000000000000000000000000000000000000001",
  ]) {
    const reports: string[] = [];
    const client = { readContract } as unknown as Client;
    assert.equal(await checkCowShedDeployment(client, (check) => reports.push(check)), false);
    assert.deepEqual(reports, ["CoW Shed deployment check"]);
  }
});
