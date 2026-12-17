// Opt in with SOL_DSH_EXECUTABLE and SOL_DSH_MODULE_ROOT. Real subprocesses,
// SDK, tool dispatch, Omni client and parsing. Only the two providers, the
// mounted reader and the database/journal callbacks use offline substitutes.
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it, vi } from "vitest";
import { planSessionBrief } from "@/lib/sol-brief-session";
import type { ExecutionEvent } from "@/lib/sol-execution-evidence";
import { createOmniMethodTool, type OmniMethodKey } from "@/lib/sol-omni-methods";
import { omniSearch } from "@/lib/sol-omni-methods-protocol";
import { detail, resetReader, response, scope, search, stubReader, token, tokenPath, url } from "./sol-omni-methods-fixture";

vi.mock("@/lib/sol-omni-methods-protocol", async original => {
  const protocol = await original<typeof import("@/lib/sol-omni-methods-protocol")>();
  return { ...protocol, OMNI_ORIGIN_HASH: protocol.omniDigest("https://omni.invalid") };
});
vi.mock("node:fs/promises", async original => ({
  ...await original<typeof import("node:fs/promises")>(), open: vi.fn(),
}));
afterEach(resetReader);

const speakerBrief = "同一款音箱有三种颜色，想让人一眼看出是同一系列。请用 Omni 找一种方法，只给文字方案。";
const use = { application:"三款音箱的标题下沿都距机身一个字高。", check:"遮住品牌，混排缩略图，看能否归到同一组。" };
const searchTool = "search_omni_methods";
const readTool = "read_omni_method";
type RequestTool = {function:{name:string;parameters:{properties:Record<string,{enum?:string[]}>}}};

it.skipIf(!process.env.SOL_DSH_EXECUTABLE || !process.env.SOL_DSH_MODULE_ROOT)
  .each(["adopt", "one-direction", "one-draft", "decline", "empty", "unread", "swapped",
    "unrelated", "disabled", "current-only"] as const)(
  "runs the real Sol → Rust → DSH → method client path, %s", async mode => {
    const enabled = mode !== "disabled" && mode !== "current-only";
    const lookUp = enabled && mode !== "unrelated";
    const openDetail = lookUp && mode !== "empty" && mode !== "unread";
    const skill = lookUp ? "design-research" : "brand-guidance";
    const legacySearch = vi.fn(async () => { throw Error("Unexpected case search"); });
    const http = stubReader();
    http.mockResolvedValueOnce(response(mode === "empty" ? { items:[], has_more:false } : search))
      .mockResolvedValueOnce(response(detail));
    const methodsSeen: OmniMethodKey[][] = [];
    const events: ExecutionEvent[] = [];
    const signal = new AbortController().signal;
    const omniMethods = createOmniMethodTool({
      scope, signal, validateTask: async () => {}, remember: async keys => { methodsSeen.push(keys); },
    });
    const home = await mkdtemp(join(tmpdir(), "sol-omni-dsh-"));
    const steps = ["skill", ...(lookUp ? [searchTool] : []), ...(openDetail ? [readTool] : []),
      ...(mode === "one-draft" ? ["skill"] : [])];
    let requests = 0, methodRef = "";
    let gatewayError: unknown;
    const server = createServer(async (req, res) => {
      try {
        let raw = "";
        for await (const chunk of req) raw += chunk;
        expect(req.url).toBe("/v1/chat/completions");
        for (const internal of [token, tokenPath, detail.method_id, detail.evidence[0]!.title]) {
          expect(raw).not.toContain(internal);
        }
        const request = JSON.parse(raw) as {tools:RequestTool[];messages:{content:string}[]};
        const tools = new Map(request.tools.map(({function:fn}) => [fn.name, fn.parameters]));
        expect(tools.has(searchTool)).toBe(enabled);
        expect(tools.has(readTool)).toBe(enabled);
        if (enabled) {
          // The model may select exactly the same vocabulary that the worker permits.
          const fields = tools.get(searchTool)!.properties;
          expect(fields.q!.enum).toEqual(omniSearch.shape.q.options);
          for (const name of ["medium","constraint","validation"] as const) {
            expect(fields[name]!.enum).toEqual(omniSearch.shape[name].unwrap().options);
          }
        }
        const index = requests++;
        const previous = request.messages.at(-1)!.content;
        if (index === 1) expect(previous).toContain(`<skill_content name="${skill}">`);
        if (index === 2) {
          const result = JSON.parse(previous);
          if (mode === "empty") expect(result).toEqual({status:"empty", items:[], hasMore:false});
          else {
            expect(result.status).toBe("found");
            methodRef = result.items[0].methodRef;
            expect(methodRef).toMatch(/^M-[0-9a-f]{24}$/);
          }
        }
        if (index === 3) expect(JSON.parse(previous)).toMatchObject({
          status:"read", methodRef, method:{fails_when:["横幅裁切"], validation:"hypothesis"},
        });
        const tool = steps[index];
        const args = tool === "skill" ? {name:index === 0 ? skill : "brand-campaign"}
          : tool === searchTool ? {q:"系列"} : {methodRef};
        const changedRef = methodRef.slice(0,-1) + (methodRef.endsWith("0") ? "1" : "0");
        const methodUses = [{methodRef:mode === "swapped" ? changedRef : methodRef, ...use}];
        const answer = {
          primarySkill:mode === "one-draft" ? "brand-campaign" : skill,
          recommendation: mode === "empty" ? "本次没有可用方法。"
            : mode === "decline" ? "横幅会裁掉标题，放弃这条方法。"
            : lookUp ? "固定标题间距的做法待试。" : "按本项目已确认的品牌色排版。",
          ...((mode === "adopt" || mode === "unread" || mode === "swapped") && {methodUses}),
          ...(mode === "one-direction" && {directions:{requested:2,items:[
            {title:"居中", idea:"统一居中对齐。"},
            {title:"间距", idea:"用标题到机身的距离串联三幅。", methodUses},
          ]}}),
          ...(mode === "one-draft" && {design:{items:[
            {title:"横幅",direction:"音箱并排，左右留出裁切空间。",ratio:"16:9"},
            {title:"方稿",direction:"三款音箱维持标题与主体的固定距离。",ratio:"1:1",methodUses},
          ]}}),
        };
        const delta = tool ? {role:"assistant",tool_calls:[{id:"call_" + index,index:0,type:"function",
          function:{name:tool,arguments:JSON.stringify(args)}}]} : {role:"assistant",content:JSON.stringify(answer)};
        res.writeHead(200, {"Content-Type":"text/event-stream"});
        for (const choice of [{delta, finish_reason:null}, {delta:{}, finish_reason:tool ? "tool_calls" : "stop"}]) {
          res.write("data: " + JSON.stringify({id:"test",object:"chat.completion.chunk",created:1,
            model:"protocol",choices:[{index:0,...choice}]}) + "\n\n");
        }
        res.end("data: [DONE]\n\n");
      } catch (error) {
        gatewayError = error;
        res.writeHead(500).end();
      }
    });
    try {
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const addr = server.address();
      if (!addr || typeof addr === "string") throw Error("loopback fixture unavailable");
      vi.stubEnv("SOL_DSH_HOME", home);
      vi.stubEnv("SOL_DSH_NODE", process.env.SOL_DSH_NODE || process.execPath);
      vi.stubEnv("SOL_DSH_SIDECAR", process.env.SOL_DSH_SIDECAR || fileURLToPath(new URL("../../sol-session/sidecar.mjs", import.meta.url)));
      vi.stubEnv("SOL_DSH_MODEL", "protocol");
      vi.stubEnv("SOL_DSH_MODEL_URL", "http://127.0.0.1:" + addr.port + "/v1");
      const planned = planSessionBrief(
        {product:"音箱", brand:"离线品牌", goal:"三色系列", audience:"", approvedCopy:"",
          visualRequirements:"", rules:[], referencePlanning:true, referenceDate:"2026-12-17"},
        {message:lookUp ? speakerBrief : "只看本项目的品牌色。", access:"suggest",
          ...(mode === "current-only" && {reference:"current-only" as const})},
        {id:randomBytes(32).toString("hex"), affinity:"fixture", resume:false, audience:""},
        20000, {canvas:{name:"画布", revision:1}, work:[], vision:{versionId:null,checkedHash:null,evidence:[]}},
        steps.length + 1, signal, undefined, legacySearch,
        {record:async event => { events.push(event); }, claimRepair:async () => false},
        false, mode === "disabled" ? undefined : {omniMethods},
      ).catch(error => { throw gatewayError ?? error; });
      if (mode === "unread" || mode === "swapped") await expect(planned).rejects.toThrow(/Omni 方法引用未核实/);
      else {
        const result = await planned;
        expect(result.audit.reads.filter(r => r.source === "agent").map(r => r.name)).toEqual(steps.filter(s => s !== "skill"));
        const bound = {methodId:detail.method_id, version:detail.version, validation:detail.validation, ...use};
        if (mode === "one-draft") {
          if (result.kind !== "design") throw Error("Expected two proposed drafts");
          expect(result.design.items.map(i => i.methodUses)).toEqual([undefined, [bound]]);
        } else {
          if (result.kind !== "review") throw Error("Expected a text-only reply");
          expect(result.review.editInstruction).toBeNull();
          expect(result.review.methodUses).toEqual(mode === "adopt" ? [bound] : undefined);
          if (mode === "one-direction") {
            expect(result.review.directions?.items.map(i => i.methodUses)).toEqual([undefined, [bound]]);
          }
        }
        expect(JSON.stringify(result)).not.toContain("methodRef");
      }
      expect(requests).toBe(steps.length + 1);
      expect(legacySearch).not.toHaveBeenCalled();
      expect(http.mock.calls.map(([endpoint]) => decodeURIComponent(String(endpoint)))).toEqual([
        ...(lookUp ? [url + "?q=系列&offset=0&limit=3"] : []),
        ...(openDetail ? [url + "/" + detail.method_id + "?version=1"] : []),
      ]);
      expect(methodsSeen.length).toBe(openDetail ? 2 : mode === "unread" ? 1 : 0);
      if (openDetail) expect(methodsSeen[1]![0]!.detailHash).toMatch(/^[a-f0-9]{64}$/);
      expect(events.filter(e => e.kind === "tool_start").map(e => e.tool)).toEqual(steps);
      const journal = JSON.stringify(events);
      for (const value of [token, tokenPath, detail.method_id, detail.problem, speakerBrief, methodRef].filter(Boolean)) {
        expect(journal).not.toContain(value);
      }
    } finally {
      server.close();
      server.closeAllConnections();
      await rm(home, {recursive:true,force:true,maxRetries:3});
    }
  }, 30000,
);
