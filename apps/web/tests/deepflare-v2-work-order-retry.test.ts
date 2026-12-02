import { randomUUID } from "node:crypto";
import { prisma } from "@brandai/db";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createWorkOrder } from "../src/lib/deepflare-v2/service";

vi.mock("../src/auth", () => ({ auth: vi.fn() }));

const scope = { workspaceId: "workspace", projectId: "project" };
const input = {
  mutationId: randomUUID(),
  brief: { text: "新品海报", mode: "DIRECTION_FIRST", inspiration: [],
    deliverables: [{ id: "poster", channel: "海报", width: 1024, height: 1024 }] },
};

afterEach(() => vi.restoreAllMocks());

describe("work-order transaction retries", () => {
  it.each(["P2002", "P2034"])("recovers a rolled back %s from another Prisma runtime", async code => {
    const conflict = Object.assign(new Error("transaction rolled back"), { code });
    const receipt = { id: "original-work-order" };
    const transaction = vi.spyOn(prisma, "$transaction").mockRejectedValueOnce(conflict).mockResolvedValue(receipt);
    await expect(createWorkOrder(scope, "designer", input)).resolves.toBe(receipt);
    expect(transaction).toHaveBeenCalledTimes(2);
  });

  it.each([["P2034", 3], ["P2028", 1], ["ECONNRESET", 1]] as const)(
    "propagates %s after %i attempt(s)", async (code, attempts) => {
      const error = Object.assign(new Error("transaction unavailable"), { code });
      const transaction = vi.spyOn(prisma, "$transaction").mockRejectedValue(error);
      await expect(createWorkOrder(scope, "designer", input)).rejects.toBe(error);
      expect(transaction).toHaveBeenCalledTimes(attempts);
    },
  );
});
