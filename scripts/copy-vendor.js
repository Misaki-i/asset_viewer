const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const copies = [
  ['node_modules/pixi.js/dist/browser/pixi.min.js', 'public/vendor/pixi.min.js'],
  ['node_modules/pixi-live2d-display/dist/index.min.js', 'public/vendor/pixi-live2d-display.min.js'],
  ['node_modules/@esotericsoftware/spine-webgl/dist/iife/spine-webgl.js', 'public/vendor/spine/spine-webgl-4.2.js'],
  ['node_modules/jszip/dist/jszip.min.js', 'public/vendor/jszip.min.js'],
];

for (const [srcRel, dstRel] of copies) {
  const src = path.join(ROOT, srcRel);
  const dst = path.join(ROOT, dstRel);
  if (!fs.existsSync(src)) {
    throw new Error(`Missing vendor bundle: ${src}`);
  }
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
}

// Patch pixi-live2d-display's Cubism4 evaluateCurve performance bug:
// Upstream calls `t.points.slice(n.basePointIndex)` without an end index on every curve every frame,
// copying millions of array elements per frame on long baked motions, plus O(N) linear segment scan.
const pixiL2dDst = path.join(ROOT, 'public/vendor/pixi-live2d-display.min.js');
const origEvaluate =
  'function te(t,e,i){const s=t.curves[e];let r=-1;const a=s.baseSegmentIndex+s.segmentCount;let o=0;for(let l=s.baseSegmentIndex;l<a;++l)if(o=t.segments[l].basePointIndex+(t.segments[l].segmentType==Vt.CubismMotionSegmentType_Bezier?3:1),t.points[o].time>i){r=l;break}if(-1==r)return t.points[o].value;const n=t.segments[r];return n.evaluate(t.points.slice(n.basePointIndex),i)}';
const fastEvaluate =
  'function te(t,e,i){const s=t.curves[e],b=s.baseSegmentIndex,a=b+s.segmentCount;if(b>=a)return 0;let lo=b,hi=a-1,r=-1;while(lo<=hi){const m=(lo+hi)>>1,sg=t.segments[m],o=sg.basePointIndex+(sg.segmentType==Vt.CubismMotionSegmentType_Bezier?3:1);if(t.points[o].time>i){r=m;hi=m-1}else lo=m+1}if(-1==r){const sg=t.segments[a-1];return t.points[sg.basePointIndex+(sg.segmentType==Vt.CubismMotionSegmentType_Bezier?3:1)].value}const n=t.segments[r];return n.evaluate(t.points.slice(n.basePointIndex,n.basePointIndex+(n.segmentType==Vt.CubismMotionSegmentType_Bezier?4:2)),i)}';

const pixiL2dCode = fs.readFileSync(pixiL2dDst, 'utf8');
if (!pixiL2dCode.includes(origEvaluate)) {
  if (!pixiL2dCode.includes(fastEvaluate)) {
    throw new Error('Failed to locate Cubism4 evaluateCurve in pixi-live2d-display.min.js for performance patch');
  }
} else {
  fs.writeFileSync(pixiL2dDst, pixiL2dCode.replace(origEvaluate, fastEvaluate), 'utf8');
}
console.log('Copied 4 frontend vendor bundles into public/vendor/ (with pixi-live2d-display evaluateCurve patch).');
