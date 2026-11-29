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
console.log('Copied 4 frontend vendor bundles into public/vendor/');
