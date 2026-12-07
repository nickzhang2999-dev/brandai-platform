import { z } from "zod";
import { prisma } from "@brandai/db";
import { ApiException, handleError, parse, requireUser } from "@/lib/api";
import { requireWorkspaceRole } from "@/lib/workspace";
import { getProject, serializeVersion } from "@/lib/generations";
import { getConfirmedRules } from "@/lib/rules";
import { canReleaseVersion } from "@brandai/contracts";
import { appendDeliveryImage, buildDeliveryZip, deliveryTooLarge, MAX_DELIVERY_BYTES, readDeliveryImage } from "@/lib/project-delivery-zip";

/**
 * M6 · 交付包导出 — POST { versionIds[] } streams a ZIP containing:
 *   images/<gen>-v<idx>.<ext>   — every selected version's image
 *   rules.json / rules.md       — the workspace's CONFIRMED brand rules
 *   compliance.json             — each exported version's complianceReport
 *   manifest.json               — project + export metadata
 *
 * The design UI opts into complete delivery. Older API clients keep the
 * partial-package contract, including per-image errors in the manifest.
 * Reads only; never mutates M3/M4/M5 state.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ExportInput = z.object({
  versionIds: z.array(z.string()).min(1),
  requireComplete: z.boolean().optional(),
});

function rulesMarkdown(
  rules: Awaited<ReturnType<typeof getConfirmedRules>>,
): string {
  const lines = ["# 品牌视觉规范（已确认）", ""];
  if (rules.length === 0) lines.push("_暂无已确认规则。_");
  for (const r of rules) {
    lines.push(
      `## ${r.type} · ${r.strength}`,
      "",
      r.summary,
      "",
      "```json",
      JSON.stringify(r.value, null, 2),
      "```",
      "",
    );
  }
  return lines.join("\n");
}

export async function POST(
  req: Request,
  { params }: { params: Promise<{ wsId: string; projectId: string }> },
) {
  try {
    const user = await requireUser();
    const { wsId, projectId } = await params;
    const { role } = await requireWorkspaceRole(wsId, user.id, "REVIEWER");

    const project = await getProject(wsId, projectId);
    if (!project) throw new ApiException(404, "Project not found");

    const { versionIds, requireComplete = false } = parse(ExportInput, await req.json());
    const selected = [...new Set(versionIds)];
    if (selected.length > 100) throw new ApiException(413, "每包最多可选 100 个版本，请分批导出。");
    const rules = await getConfirmedRules(wsId, { respectKitAvailability: true });
    const webStream = await buildDeliveryZip(req.signal, async (archive, signal) => {
      const manifest = {
        generatedAt: new Date().toISOString(),
        workspaceId: wsId,
        project,
        ruleCount: rules.length,
        versions: [] as Array<{
          versionId: string;
          generationId: string;
          index: number;
          imageFile: string;
          sceneType: string;
          sellingPoint: string;
          isFinal: boolean;
          hasComplianceReport: boolean;
          imageError?: string;
        }>,
        // E8 — Campaign Kit grouping: how many exported images per scene type,
        // so a delivered set reads as a structured kit, not a flat pile.
        scenes: [] as Array<{ sceneType: string; imageCount: number }>,
      };
      const compliance: Record<string, unknown> = {};

      const issues: { selectionIndex: number; reason: string }[] = [];
      const usedNames = new Set<string>();
      let imageBytes = 0;
      for (const [position, id] of selected.entries()) {
        signal.throwIfAborted();
        const row = await prisma.generationVersion.findFirst({
          where: { id, generation: { workspaceId: wsId, projectId } },
          include: {
            generation: { select: { id: true, sceneType: true, sellingPoint: true } },
            studioGeneratedMaterial: { select: {
              workspaceId: true, projectId: true, status: true, objectKey: true, sha256: true,
            } },
          },
        });
        if (!row || !canReleaseVersion(role, row)) {
          if (requireComplete) issues.push({ selectionIndex: position, reason: "所选版本不可交付，请核对选择或发布状态" });
          continue;
        }
        const version = serializeVersion(row);
        const generation = row.generation;
        const base = `images/${encodeURIComponent(generation.id)}-v${version.index}`;
        let baseName = base;
        let suffix = 1;
        while (usedNames.has(baseName)) baseName = `${base}-${++suffix}`;
        usedNames.add(baseName);
        const item = {
          versionId: version.id, generationId: generation.id, index: version.index,
          imageFile: `${baseName}.png`, sceneType: generation.sceneType,
          sellingPoint: generation.sellingPoint, isFinal: version.isFinal,
          hasComplianceReport: !!version.complianceReport,
        };
        let bytes: Buffer;
        try {
          const source = await readDeliveryImage(version.imageUrl, row.studioGeneratedMaterial, wsId, projectId, requireComplete, signal);
          bytes = source.bytes;
          item.imageFile = `${baseName}.${source.extension}`;
        } catch (error) {
          signal.throwIfAborted();
          if (requireComplete) {
            issues.push({ selectionIndex: position, reason: "归档图片不可读取或校验失败" });
            continue;
          }
          manifest.versions.push({ ...item, imageError: String(error) });
          if (version.complianceReport) compliance[version.id] = version.complianceReport;
          continue;
        }
        imageBytes += bytes.length;
        if (imageBytes > MAX_DELIVERY_BYTES) throw deliveryTooLarge();
        if (!issues.length) await appendDeliveryImage(archive, bytes, item.imageFile, signal);
        manifest.versions.push(item);
        if (version.complianceReport) {
          compliance[version.id] = version.complianceReport;
        }
      }

      if (issues.length) {
        const items = issues.map(issue => `第 ${issue.selectionIndex + 1} 件：${issue.reason}`);
        throw new ApiException(409, `未生成交付包。\n${items.join("\n")}`, { issues });
      }
      if (!manifest.versions.length) throw new ApiException(404, "No exportable versions in this project");

      // Roll up the exported versions by scene type for the kit grouping.
      const sceneCounts = new Map<string, number>();
      for (const v of manifest.versions) {
        sceneCounts.set(v.sceneType, (sceneCounts.get(v.sceneType) ?? 0) + 1);
      }
      manifest.scenes = [...sceneCounts.entries()].map(
        ([sceneType, imageCount]) => ({
          sceneType,
          imageCount,
        }),
      );

      archive.append(JSON.stringify(rules, null, 2), {
        name: "rules.json",
      });
      archive.append(rulesMarkdown(rules), { name: "rules.md" });
      archive.append(JSON.stringify(compliance, null, 2), {
        name: "compliance.json",
      });
      archive.append(JSON.stringify(manifest, null, 2), {
        name: "manifest.json",
      });
    });

    const fileName = `delivery-${project.name.replace(/[^\w.-]+/g, "_")}.zip`;
    return new Response(webStream, {
      headers: {
        "content-type": "application/zip",
        "content-disposition": `attachment; filename="${fileName}"`,
        "cache-control": "no-store",
      },
    });
  } catch (err) {
    return handleError(err);
  }
}
