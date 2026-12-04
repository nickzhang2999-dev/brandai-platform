import { beforeEach, describe, expect, it, vi } from "vitest";
import type { InspirationCaseCard, SolImageMeasurements } from "@brandai/contracts";
import { findDesignCases, type SolImageQuery } from "@/lib/inspiration/sol-retrieval";
import { SolReferenceImageUnavailable } from "@/lib/inspiration/library-scope";
import { hashStudioPayload } from "@/lib/studio-generation-policy";
import { ApiException } from "@/lib/api-exception";

const services = vi.hoisted(() => ({
  currentCases: vi.fn(),
  readMeasurements: vi.fn(),
  computeMeasurement: vi.fn(),
  findEmbeddings: vi.fn(),
}));
vi.mock("@brandai/db", () => ({prisma:{inspirationEmbedding:{findMany:services.findEmbeddings}}}));
vi.mock("@/lib/inspiration/service", () => ({ currentCases: services.currentCases, getCase: vi.fn() }));
vi.mock("../src/auth", () => ({ auth: vi.fn() }));
vi.mock("@/lib/inspiration/config", () => ({ inspirationEnabled: () => true }));
vi.mock("@/lib/inspiration/library", () => ({ resolveLibrary: async () => ({ id: "active-library" }) }));
vi.mock("@/lib/inspiration/snapshot-image-measurements", () => ({
  readSnapshotImageMeasurements: services.readMeasurements,
}));
vi.mock("@/lib/inspiration/sol-image-measurements", () => ({
  addKnownImageMeasurements: services.computeMeasurement,
  measurementKey: (_library: string, caseId: string) => caseId,
}));

const workspaceId = "brand";
const libraryId = "active-library";
const pixel: SolImageMeasurements = { width: 36, height: 36, palette: ["#336699"], lightness: Array<number>(9).fill(53) };
function fixture(caseId: string, title: string): InspirationCaseCard {
  return {
    caseId, title, libraryId, revision: 1, summary: "", brandOrTeam: "", analysisAllowed: true, tags: {}, claims: [],
    sources: [{ sourceId: "origin", url: "https://example.invalid/" + caseId }],
    images: [{ imageId: "picture", sourceId: "origin", url: "/images/" + caseId }],
  };
}
const seed = fixture("seed-501", "留白 海报");
const candidate = fixture("related", "海报 留白");
const key = { kind: "inspiration" as const, id: seed.caseId, libraryId,
  version: hashStudioPayload([libraryId, seed.caseId, seed.revision]) };
const appearance: SolImageQuery = { key, imageId: "picture", measurements: pixel };
const referenceOnly: SolImageQuery = { key, imageId: "picture", use: "reference_only" };
const current = (cases: InspirationCaseCard[]) => ({ hasActiveRelease: true, cases });

describe("Sol reference image lookup scope", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    services.readMeasurements.mockResolvedValue(new Map([[candidate.caseId, new Map([["picture", pixel]])]]));
    services.findEmbeddings.mockResolvedValue([]);
  });

  it("uses a known reference outside the default candidate pool and excludes that case from results", async () => {
    services.currentCases.mockImplementation(async (_workspace, _library, ids, lexical) => {
      if (lexical) return current([seed, candidate]);
      if (ids) return current([seed, candidate].filter(c => ids.includes(c.caseId)));
      return current([candidate]);
    });

    const mixed = await findDesignCases(workspaceId, "留白 海报", "留白 海报", undefined, false, appearance);
    expect(mixed.map(c => [c.caseId, c.matchedImageId])).toEqual([[candidate.caseId, "picture"]]);
    expect(services.currentCases).toHaveBeenCalledWith(workspaceId, libraryId, [seed.caseId]);
    expect(services.readMeasurements).toHaveBeenCalledTimes(1);

    services.currentCases.mockClear();
    services.readMeasurements.mockClear();
    const basedOnText = await findDesignCases(workspaceId, "留白 海报", "留白 海报", undefined, false, referenceOnly);
    expect(basedOnText.map(c => [c.caseId, c.matchedImageId])).toEqual([[candidate.caseId, undefined]]);
    expect(services.currentCases.mock.calls.slice(1).map(args => args[2])).toEqual([
      [seed.caseId], [seed.caseId, candidate.caseId],
    ]);
    expect(services.readMeasurements).not.toHaveBeenCalled();
    expect(services.computeMeasurement).not.toHaveBeenCalled();
  });

  it("considers later archived measurements without expanding the cold decode allowance", async () => {
    const multi = {...candidate, images:[...["one","two","three","four"].map(imageId=>({
      imageId, sourceId: "origin", url: "/images/" + imageId,
    })), {imageId:"not-sourced", sourceId:"absent", url:"/images/not-sourced"}]};
    const darker = {...pixel, lightness:Array<number>(9).fill(20)};
    const all = new Map([
      ["one",darker],["two",darker],["three",darker],
      ["four",{...pixel,lightness:Array<number>(9).fill(54)}],["not-sourced",pixel],
    ]);
    services.readMeasurements.mockImplementation(async (_library, targets: Array<{imageId?:string}>) => {
      const images = new Map([...all].filter(([imageId])=>targets.some(target=>!target.imageId||target.imageId===imageId)));
      return new Map([[multi.caseId,images]]);
    });
    services.currentCases.mockImplementation(async (_workspace, _library, ids) =>
      current(ids?[seed,multi].filter(c=>ids.includes(c.caseId)):[multi]));

    const hits=await findDesignCases(workspaceId,"","",undefined,false,appearance);
    expect(hits.map(c=>[c.caseId,c.matchedImageId])).toEqual([[multi.caseId,"four"]]);
    expect(services.readMeasurements).toHaveBeenCalledWith(libraryId,[{caseId:multi.caseId,revision:multi.revision}]);
    expect(services.computeMeasurement).not.toHaveBeenCalled();
  });

  it("measures the photo containing every required detail ahead of a closer sibling, without combining separate views", async () => {
    const picture = (imageId: string) => ({imageId,sourceId:"origin",url:"/images/"+imageId});
    const note = (claimId: string,imageId: string,text: string) => ({
      claimId,kind:"visual_observation" as const,text,imageIds:[imageId],sourceIds:["origin"],
    });
    const both = {...candidate,images:[picture("front"),picture("interior")],claims:[
      note("tray","interior","木质内槽清楚可见"),note("matches","interior","红头火柴排列在右侧"),
    ]};
    const separate = {...fixture("split","火柴盒"),images:[picture("first"),picture("second")],claims:[
      note("split-tray","first","木质内槽清楚可见"),note("split-matches","second","红头火柴排列在右侧"),
    ]};
    services.currentCases.mockImplementation(async (_workspace,_library,ids) =>
      current(ids?[seed,both,separate].filter(c=>ids.includes(c.caseId)):[both,separate]));
    services.readMeasurements.mockResolvedValue(new Map([
      [both.caseId,new Map([["front",pixel]])],
      [separate.caseId,new Map([["first",pixel],["second",pixel]])],
    ]));
    services.computeMeasurement.mockImplementation(async (_ws,item) => {
      item.images[0].measurements={...pixel,lightness:Array<number>(9).fill(14)};
    });
    const hits=await findDesignCases(workspaceId,"火柴盒 内槽 红头火柴","火柴盒 内槽 红头火柴",
      undefined,false,appearance,["内槽","红头火柴"]);
    expect(hits.map(c=>c.caseId)).toEqual([both.caseId,separate.caseId]);
    expect(hits[0]).toMatchObject({matchedImageId:"interior",matchedObservationIds:["tray","matches"]});
    expect(hits[1]).not.toHaveProperty("matchedImageId");
    expect(hits[1]).not.toHaveProperty("matchedObservationId");
    expect(services.computeMeasurement).toHaveBeenCalledTimes(1);
    expect(services.computeMeasurement).toHaveBeenCalledWith(workspaceId,
      expect.objectContaining({images:[expect.objectContaining({imageId:"interior"})]}),true);
  });

  it("gives eligible cases a first measurement even when another case has many views and is withdrawn", async () => {
    const evidenceCase=(id:string,views:number):InspirationCaseCard=>{
      const images=Array.from({length:views},(_,i)=>({imageId:"view-"+i,sourceId:"origin",url:"/images/"+i}));
      return {...fixture(id,"火柴盒"),images,claims:images.map(({imageId})=>({claimId:imageId,
        kind:"visual_observation",text:"内槽和红头火柴同框",imageIds:[imageId],sourceIds:["origin"]}))};
    };
    const withdrawn=evidenceCase("a-many-views",7), accessible=evidenceCase("b-one-view",1);
    services.currentCases.mockImplementation(async (_workspace,_library,ids) =>
      current(ids?[seed,accessible].filter(c=>ids.includes(c.caseId)):[withdrawn,accessible]));
    services.readMeasurements.mockResolvedValue(new Map());
    services.computeMeasurement.mockImplementation(async (_ws,item) => {
      if(item.key.id===withdrawn.caseId)throw new ApiException(404,"case withdrawn");
      item.images[0].measurements=pixel;
    });
    const hits=await findDesignCases(workspaceId,"火柴盒 内槽 红头火柴","火柴盒 内槽 红头火柴",
      undefined,false,appearance,["内槽","红头火柴"]);
    expect(services.computeMeasurement.mock.calls.map(([,item])=>item.key.id)).toEqual([withdrawn.caseId,accessible.caseId]);
    expect(hits.map(hit=>[hit.caseId,hit.matchedImageId])).toEqual([[accessible.caseId,"view-0"]]);
  });

  it.each(["withdrawn", "new-revision", "missing-source"])(
    "separates a %s reference during lookup from an ordinary empty result",
    async (state) => {
      const latest = state === "withdrawn" ? [] : state === "new-revision"
        ? [{ ...seed, revision: 2 }] : [{ ...seed, sources: [] }];
      services.currentCases
        .mockResolvedValueOnce(current([candidate]))
        .mockResolvedValueOnce(current([seed]))
        .mockResolvedValueOnce(current([...latest, candidate]));
      await expect(findDesignCases(workspaceId, "留白", "留白", undefined, false, referenceOnly))
        .rejects.toBeInstanceOf(SolReferenceImageUnavailable);
      expect(services.readMeasurements).not.toHaveBeenCalled();
    },
  );
});
