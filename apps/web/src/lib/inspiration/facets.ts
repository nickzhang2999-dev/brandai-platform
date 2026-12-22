import type { InspirationFacets } from '@brandai/contracts';
import { posterPlanner } from '../deepflare-v2/feature';
import { omniMethodsEnabled } from '../sol-omni-methods';
import { allowsMethodPlanning } from '../sol-method-research';
import { readOmniPolicy } from '../omni-policy';
import { pilotScope, PilotBindingUnavailable } from '../sol-pilot-binding';
import { readPilotBudget } from '../sol-pilot-budget';
import { requireBoardProject } from './boards';
import { catalogMetadata } from './catalog';
import { resolveLibrary } from './library';
import { PublishedCase } from './protocol';
import { activeRecords } from './replica';
import { isSnapshotRelease, snapshotFacetRows } from './snapshot-catalog';

const groups = ['kind', 'industry', 'medium', 'task'] as const;
type Group = typeof groups[number];

// Status indicates local eligibility only. No external probes or embedding on GET.
async function canAskForMethods(workspaceId: string, userId: string, projectId: string|null) {
  if (projectId === null) return false;
  await requireBoardProject(workspaceId, projectId);
  if (posterPlanner(workspaceId) !== 'dsh' || !omniMethodsEnabled({workspaceId,userId,projectId})) return false;
  try {
    const budget = await readPilotBudget({...pilotScope(workspaceId,userId), projectId});
    return budget.text.state === 'available' && allowsMethodPlanning(await readOmniPolicy());
  } catch (e) {
    if (e instanceof PilotBindingUnavailable) return false;
    throw e;
  }
}

export async function readFacets(owner: {workspaceId: string; userId: string}, projectId: string|null, libraryId?: string) {
  const {workspaceId, userId} = owner;
  const library = await resolveLibrary(workspaceId, libraryId);
  const {release, records} = await activeRecords(library, {skipSnapshotRecords: true});
  const result: InspirationFacets = {
    kind: Object.create(null), industry: Object.create(null), medium: Object.create(null), task: Object.create(null),
    searchMode: 'keyword-tags', methodsReady: await canAskForMethods(workspaceId, userId, projectId),
  };
  if (release && isSnapshotRelease(release)) {
    for (const row of await snapshotFacetRows(library.id, release.releaseId)) {
      const group = groups.find(key => key === row.groupName);
      if (group) result[group][row.tag] = row.total;
    }
  } else {
    for (const row of records) {
      const {contentType, tags} = catalogMetadata(PublishedCase.parse(row.body));
      for (const group of groups) {
        const values = group === 'kind' ? [contentType] : tags[group] ?? [];
        for (const value of new Set(values)) increment(result[group], value);
      }
    }
  }
  return result;
}

function increment(counts: InspirationFacets[Group], value: string) {
  counts[value] = (counts[value] ?? 0) + 1;
}
