import type { InspirationBoardReference, InspirationCaseCard, SolPosterInput } from "@brandai/contracts";
import { researchExcerpt } from "./inspiration/research-excerpt";
import { ApiException } from "./api-exception";
import { resolveBoardReferences } from "./inspiration/boards";
import { sourcedImageObservations } from "./inspiration/catalog";
import { getChat } from "./inspiration/service";

export const inspirationUnavailable="指定案例或图片已失效，或本次操作超出文字讨论范围。请重新选择案例或开始新需求。";

export function inspirationTextTurn(turn:NonNullable<SolPosterInput["conversation"]>) {
  return (turn.access??"suggest")==="suggest" && !turn.inspectImage && !turn.direction &&
    !turn.reference && !turn.nativeCanvasOnly && !turn.compareEditFor && !turn.locateEditRegion && !turn.detailSelection;
}

export async function currentInspiration(workspaceId:string,userId:string,refs:InspirationBoardReference[],researchId?:string,db?:import("@brandai/db").Prisma.TransactionClient) {
  try {
    const cards=await resolveBoardReferences(workspaceId,refs,db);
    if(!researchId)return {cards};
    // Only the ID crosses the handoff. Re-read the authenticated user's
    // original completed answer, checking the entire ordered citation set.
    const chat=await getChat(workspaceId,userId,researchId,db);
    if(chat.id!==researchId || chat.status!=="SUCCEEDED" || chat.outcome!=="answered" || !chat.answer?.trim() ||
      chat.citations.length!==refs.length || chat.citations.some((card,i)=>{
        const ref=refs[i]!;
        return !card.analysisAllowed || card.libraryId!==ref.libraryId || card.caseId!==ref.caseId ||
          card.revision!==ref.revision || !!ref.imageId;
      }))return null;
    // The authenticated answer narrows image observations to what was selected.
    // Replacing its citations with a fresh full-case card would widen that scope.
    return {cards:chat.citations,researchExcerpt:researchExcerpt(chat.answer,chat.citations).preview};
  }
  catch (err) {
    if(err instanceof ApiException && [403,404,409,422,503].includes(err.status)) return null;
    throw err;
  }
}

// Only the user-selected aspect and the authorized text are exposed to the
// planner. Keep URLs, images, library IDs and unrelated observations out.
export function inspirationContext(refs:InspirationBoardReference[],cards:InspirationCaseCard[],researchExcerpt?:string) {
  const references=refs.map((ref,index)=>{
    const card=cards[index];
    if(!card?.analysisAllowed || card.libraryId!==ref.libraryId || card.caseId!==ref.caseId ||
      card.revision!==ref.revision) throw new ApiException(409,inspirationUnavailable);
    const image=ref.imageId ? card.images.findIndex(i=>i.imageId===ref.imageId)+1 : undefined;
    if(image===0)throw new ApiException(409,inspirationUnavailable);
    const observations=sourcedImageObservations(card)
      .filter(c=>c.imageIds.length===1 && (!ref.imageId || c.imageIds[0]===ref.imageId))
      .slice(0,3).map(c=>({image:card.images.findIndex(i=>i.imageId===c.imageIds[0])+1,text:c.text.slice(0,200)}));
    return {number:index+1,title:card.title.slice(0,160),revision:ref.revision,image,
      aspect:ref.aspect,note:ref.note,avoid:ref.avoid,caseSummary:card.summary.slice(0,320),observations};
  });
  return {references,researchExcerpt};
}
