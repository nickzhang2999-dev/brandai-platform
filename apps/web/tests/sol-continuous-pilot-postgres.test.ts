import { randomUUID } from "node:crypto";
import { prisma } from "@brandai/db";
import { expect, it, vi } from "vitest";
import { readPilotBudget, releaseUnusedPilotText, reservePilotCalls } from "../src/lib/sol-pilot-budget";
import { bindTestContinuous, bindTestMediaWindow } from "./sol-pilot-fixture";

it.skipIf(!process.env.SOL_AGENT_TEST_DB)("meters an uncapped account across workers without reopening a closed media window", async () => {
  const db = new URL(process.env.SOL_AGENT_TEST_DB!);
  if (db.hostname !== "127.0.0.1" || db.pathname !== "/sol_agent_test" || db.href !== process.env.DATABASE_URL) {
    throw new Error("isolated DB required");
  }
  const suffix = randomUUID();
  const { scope: old } = bindTestMediaWindow({ bindingId: "sol-product-20261205-media-" + suffix, generateLimit: 1 });
  const id = "sol-continuous-" + suffix;
  try {
    await prisma.$transaction(tx => reservePilotCalls(tx, old, "generate", 1));
    const { scope } = bindTestContinuous(id, old.userId, old.workspaceId);
    const opens = () => readPilotBudget(scope);
    const reserveText = () => prisma.$transaction(tx => reservePilotCalls(tx, scope, "text", 8));
    const reserveImage = () => prisma.$transaction(tx => reservePilotCalls(tx, scope, "generate", 1));
    const reservations = await Promise.all(Array.from({ length: 6 }, reserveText));
    expect(reservations).toEqual([8, 8, 8, 8, 8, 8]);
    await Promise.all(Array.from({ length: 5 }, reserveImage));

    // A completed turn can release its known-unused calls. Unknown requests remain reserved.
    await prisma.$transaction(tx => releaseUnusedPilotText(tx, scope, 3));
    expect(await opens()).toMatchObject({
      text: { state: "available", limit: null, remaining: null, used: 45 },
      generate: { limit: null, used: 5 },
      edit: { state: "unconfigured" },
    });
    await expect(prisma.$transaction(tx => reservePilotCalls(tx, old, "generate", 1))).rejects.toMatchObject({status: 503});
    await expect(prisma.$transaction(tx => reservePilotCalls(tx, {...scope, userId: "another-designer"}, "text", 1))).rejects.toMatchObject({status: 403});

    vi.stubEnv("SOL_PILOT_GENERATE_BINDING", "");
    expect((await opens()).generate).toMatchObject({state: "unconfigured", used: 5});
    await expect(reserveImage()).rejects.toMatchObject({status: 503});
    const rows = await prisma.solPilotUsage.findMany({where: {bindingId: {in: [old.bindingId, id]}}});
    expect(rows).toHaveLength(3);
    expect(rows).toEqual(expect.arrayContaining([
      expect.objectContaining({bindingId: old.bindingId, operation: "generate", used: 1}),
      expect.objectContaining({bindingId: id, operation: "generate", used: 5}),
      expect.objectContaining({bindingId: id, operation: "text", used: 45}),
    ]));
  } finally {
    vi.unstubAllEnvs();
    await prisma.solPilotUsage.deleteMany({where: {bindingId: {in: [old.bindingId, id]}}});
  }
});
