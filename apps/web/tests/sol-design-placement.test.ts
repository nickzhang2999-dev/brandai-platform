import { expect,it } from "vitest";
import { emptyOwnedDocument, parseOwnedDocument,serializeOwnedDocument } from "../src/lib/owned-canvas-model";
import { placeSolDesign,SolCanvasCommand } from "../src/components/owned-canvas/sol-design-placement";
const hash="a".repeat(64), target={shapeId:"shape:original",assetSha256:hash};
const row={id:"spb_"+"b".repeat(64),target};
const doc=emptyOwnedDocument();
doc.items.push({id:target.shapeId,kind:"image",assetId:"source",assetSha256:hash,url:"/api/workspaces/ws/assets/source/raw",
  parentId:doc.pageId,x:0,y:0,w:100,h:100,rotation:0,opacity:1});
const image={assetId:"output",assetSha256:hash,versionId:"v1",url:"/api/workspaces/ws/assets/output/raw",height:300,width:500,mimeType:"image/png"};
it("saves separate editable images and headings, restores them, preserves manual changes on replay",()=>{
  const input=SolCanvasCommand.parse({kind:"detail",modules:[{title:"产品",image},{title:"规格",image}]});
  const initial=placeSolDesign(doc,"ws",row,input);
  const changed=initial.items.find(i=>i.kind==="text")!;
  changed.text="修改后的标题";
  const restored=parseOwnedDocument(serializeOwnedDocument(initial));
  expect(restored.warnings).toEqual([]);
  expect(restored.items.filter(i=>i.frameId)).toHaveLength(4);
  expect(restored.items.find(i=>i.id===changed.id)?.text).toBe("修改后的标题");
  expect(placeSolDesign(restored,"ws",row,input)).toBe(restored);
  expect(()=>placeSolDesign(doc,"other",row,input)).toThrow();
});
it("applies only the approved layer property to the selected asset and honours inherited locks",()=>{
  const command=SolCanvasCommand.parse({kind:"layer",change:{kind:"opacity",value:.5}});
  expect(placeSolDesign(doc,"ws",row,command).items[0]).toEqual({...doc.items[0],opacity:.5});
  expect(doc.items[0]?.opacity).toBe(1);
  expect(()=>placeSolDesign(doc,"ws",{...row,target:{...target,assetSha256:"b".repeat(64)}},command)).toThrow();
  const frame={...doc.items[0]!,id:"shape:holder",kind:"frame" as const,locked:true};
  expect(()=>placeSolDesign({...doc,items:[frame,{...doc.items[0]!,frameId:frame.id}]},"ws",row,command)).toThrow();
});
