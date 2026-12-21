import { VisualDefectBox } from "@brandai/contracts";

// The painted rectangle includes every source pixel touched by the hint.
// Use the same outward rounding for the visibility test and the actual mask.
export function defectPixels(box: unknown, {width,height}:{width:number;height:number}) {
  const hint=VisualDefectBox.safeParse(box);
  if(!hint.success || !Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width<1 || height<1)return;
  const [x,y,r,b]=hint.data;
  const left=Math.floor(x*width/1000), top=Math.floor(y*height/1000);
  const w=Math.ceil(r*width/1000)-left, h=Math.ceil(b*height/1000)-top;
  // Rounding out on a small source can exceed the contract's 25% limit.
  if(w*h*4>width*height)return;
  return {left,top,w,h};
}
