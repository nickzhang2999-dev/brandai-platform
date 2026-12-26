import { readFileSync } from "node:fs";
import type { Page } from "playwright";
import { expect, it } from "vitest";
import { OmniCenter, OmniCenterAction, OmniSettings } from "@brandai/contracts";

// Local UI transport only. No real publisher, credentials, customers or models.
it.skipIf(!process.env.TEST_CHROME)("separates the manual trial from active receipts, method probes and policy changes", async () => {
  const [{ default: postcss }, { default: tailwind }, { default: config }] = await Promise.all([
    import("postcss"), import("tailwindcss"), import("../tailwind.config"),
  ]);
  const raw = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
  const content = [
    "../src/app/(admin)/admin/inspiration/OmniCenterPanel.tsx",
    "../src/components/OmniReceptionControls.tsx",
    "../src/components/OmniTransferMeter.tsx",
  ].map(path => ({ raw: raw(path), extension: "tsx" }));
  const css = await postcss([tailwind({ ...config, content })])
    .process(raw("../../../packages/ui/src/styles.css"), { from: undefined });
  const policy = { receiveEnabled: true, autoSync: true, intervalMinutes: 60, allowSearch: true, allowRead: false,
    allowPlan: false, allowImages: false, independentFallback: true };
  const initial = new Date().toISOString();
  const current = OmniCenter.parse({ revision: 1, policy, publisher: {
    source: "archive", enabled: true, canManage: false, automaticAllowed: false, canSync: false,
    lastSyncAt: initial, lastWithdrawalAt: initial, lastReceipt: { added: 0, updated: 0, removed: 0, unchanged: 201 },
  }, methods: { configured: false, probeOnly: true }, canProbe: true, sync: null,
  probe: { id: "method", status: "SUCCEEDED", methods: true, at: initial, message: "仅验证检索，未获准阅读方法详情。" } });
  const trial = OmniCenter.parse({ ...current, publisher: { ...current.publisher, source: "publisher", canManage: true,
    canSync: true, lastSyncAt: null, lastWithdrawalAt: null, lastReceipt: null }, methods: { configured: false }, probe: null });
  let trialReads = 0, finish = false, loseResponse = false, switched = false;
  const writeTargets: string[] = [];
  await require("./sol-panel-browser.cjs")({ adminCenter: "setup", endpoint: "/api/admin/inspiration/omni",
    handler: async (request: Request) => {
      const query = new URL(request.url).search;
      if (request.method !== "GET") writeTargets.push(query);
      if (query !== "?target=setup") return Response.json(current);
      const at = new Date().toISOString();
      if (request.method === "GET") {
        trialReads++;
        if (switched) return Response.json({ error: "范围变化" }, { status: 409 });
        if (finish && trial.sync) {
          trial.sync = { ...trial.sync, status: "SUCCEEDED", at, message: "已核对本次接收。" };
          trial.publisher.lastSyncAt = at;
          trial.publisher.lastReceipt = { added: 11, updated: 1, removed: 2, unchanged: 7 };
        }
        return Response.json(trial);
      }
      if (request.method === "PUT") {
        const update = OmniSettings.parse(await request.json());
        trial.policy = update.policy;
        trial.publisher.canSync = update.policy.receiveEnabled;
        trial.revision++;
        return Response.json(trial);
      }
      if (loseResponse) return Response.json({error:"回执不可用"}, {status:502});
      const { action } = OmniCenterAction.parse(await request.json());
      trial[action] = action === "probe"
        ? { id: action, status: "SUCCEEDED", at, publisher: true, message: "仅完成新版清单检查。" }
        : { id: action, status: "RUNNING", at, message: "正在接收图像。" };
      return Response.json({ taskId: action }, { status: 202 });
    },
    exercise: async (page: Page, requests: unknown[]) => {
      await page.setViewportSize({ width: 360, height: 740 });
      await page.addStyleTag({ content: css.css });
      const button = (name: string) => page.getByRole("button", { name, exact: true });
      const sync = button("手动接收新库"), enter = button("新库试接收"), back = button("当前灵感库");
      await page.getByText(/仅限接口测试/).waitFor();
      await page.getByText(/仅验证检索/).waitFor();
      expect(trialReads).toBe(0);
      await enter.click();
      await sync.waitFor();
      expect(await page.getByRole("switch").count()).toBe(1);
      expect(await page.getByRole("radio").count()).toBe(0);
      expect(await page.getByText(/方法库|仅验证检索|Sol 研究权限|固定归档/).count()).toBe(0);
      expect(await page.locator("dd").count()).toBe(0);
      await button("测试连接").click();
      await page.getByText("仅完成新版清单检查。").waitFor();
      await page.clock.install({ time: new Date() });
      await sync.evaluate(button => { button.click(); button.click(); });
      await page.getByText("正在接收图像。").waitFor();
      await page.getByText(/可关闭页面/).waitFor();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      trial.sync!.message = "正在继续分批接收。";
      await page.clock.fastForward(70_000);
      await page.getByText("正在继续分批接收。").waitFor();
      trial.sync!.progress = {stage:"images",completed:1800,total:3730};
      await button("刷新状态").click();
      const meter = page.getByRole("progressbar",{name:"图片核对进度"});
      await meter.waitFor();
      expect(await meter.getAttribute("aria-valuenow")).toBe("1800");
      expect(await meter.getAttribute("aria-valuemax")).toBe("3730");
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      expect(await page.getByText(/任务结果仍待核对/).count()).toBe(0);
      await back.click();
      await page.getByText("固定归档", { exact: true }).waitFor();
      expect(await page.locator("dd").allTextContents()).toEqual(["0","0","0","201"]);
      expect(await meter.count()).toBe(0);
      expect(await page.getByText("正在接收图像。").count()).toBe(0);
      finish = true;
      await enter.click();
      await page.getByText("已核对本次接收。").waitFor();
      expect(await meter.count()).toBe(0);
      expect(await page.locator("dd").allTextContents()).toEqual(["11","1","2","7"]);
      for (const enabled of [false, true]) {
        await page.getByRole("switch", { name: "允许新库手动接收" }).click();
        expect(await back.isDisabled()).toBe(true);
        await button("保存设置").click();
        await page.getByText("设置已保存。").waitFor();
        expect(trial.policy).toEqual({ ...policy, receiveEnabled: enabled });
        if (!enabled) expect(await sync.isDisabled()).toBe(true);
      }
      loseResponse = true;
      await sync.click();
      await page.getByText(/本次同步未收到任务编号/).waitFor();
      await back.click();
      await page.getByText(/仅限接口测试/).waitFor();
      expect(await button("测试连接").isEnabled()).toBe(true);
      await enter.click();
      await page.getByText(/本次同步未收到任务编号/).waitFor();
      expect(await sync.isDisabled()).toBe(true);
      switched = true;
      await button("刷新状态").click();
      await page.getByText(/新库试接收范围已变化/).waitFor();
      expect(await sync.count()).toBe(0);
      expect(await page.locator("dd").count()).toBe(0);
      expect(requests).toHaveLength(5);
      expect(writeTargets).toEqual(Array(5).fill("?target=setup"));
    },
  });
}, 30_000);
