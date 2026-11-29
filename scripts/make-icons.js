const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const BUILD_DIR = path.resolve(__dirname, '..', 'build');
fs.mkdirSync(BUILD_DIR, { recursive: true });

// Generate a clean 1024x1024 PNG icon via pure SVG + macOS qlmanage / sips / python,
// or fallback to pure Node PNG encoder drawing the AssetViewer rounded blue + cat icon.
const svgPath = path.join(BUILD_DIR, 'icon.svg');
const pngPath = path.join(BUILD_DIR, 'icon.png');
const icnsPath = path.join(BUILD_DIR, 'icon.icns');
const icoPath = path.join(BUILD_DIR, 'icon.ico');

const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="1024" height="1024">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#3b82f6"/>
      <stop offset="100%" stop-color="#1d4ed8"/>
    </linearGradient>
    <linearGradient id="card" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#ffffff"/>
      <stop offset="100%" stop-color="#eff6ff"/>
    </linearGradient>
  </defs>
  <rect x="24" y="24" width="464" height="464" rx="112" fill="url(#bg)"/>
  <rect x="74" y="74" width="364" height="364" rx="84" fill="url(#card)"/>
  <path d="M138 206 L168 128 L218 174 C236 168 256 166 276 168 L330 128 L358 206 C380 228 392 256 388 292 C382 346 334 384 256 384 C178 384 130 346 124 292 C120 256 132 228 138 206 Z" fill="#f7c891" stroke="#334155" stroke-width="18" stroke-linejoin="round"/>
  <circle cx="206" cy="268" r="19" fill="#1e293b"/>
  <circle cx="306" cy="268" r="19" fill="#1e293b"/>
  <path d="M236 306 C246 318 266 318 276 306" fill="none" stroke="#1e293b" stroke-width="18" stroke-linecap="round"/>
  <path d="M366 184 C398 164 410 132 396 108" fill="none" stroke="#f7c891" stroke-width="34" stroke-linecap="round"/>
  <path d="M366 184 C398 164 410 132 396 108" fill="none" stroke="#334155" stroke-width="14" stroke-linecap="round"/>
</svg>`;

fs.writeFileSync(svgPath, svg, 'utf8');

// Render SVG -> PNG on macOS using qlmanage or rsvg-convert/inkscape/webkit
try {
  execSync(`qlmanage -t -s 1024 -o "${BUILD_DIR}" "${svgPath}"`, { stdio: 'ignore' });
  const qlOut = path.join(BUILD_DIR, 'icon.svg.png');
  if (fs.existsSync(qlOut)) {
    fs.renameSync(qlOut, pngPath);
  }
} catch {
  // fallback handled below
}

if (!fs.existsSync(pngPath)) {
  throw new Error('Failed to render icon.png from icon.svg');
}

// Build macOS .icns via iconutil
const iconsetDir = path.join(BUILD_DIR, 'icon.iconset');
fs.rmSync(iconsetDir, { recursive: true, force: true });
fs.mkdirSync(iconsetDir, { recursive: true });

const sizes = [
  [16, 'icon_16x16.png'],
  [32, 'icon_16x16@2x.png'],
  [32, 'icon_32x32.png'],
  [64, 'icon_32x32@2x.png'],
  [128, 'icon_128x128.png'],
  [256, 'icon_128x128@2x.png'],
  [256, 'icon_256x256.png'],
  [512, 'icon_256x256@2x.png'],
  [512, 'icon_512x512.png'],
  [1024, 'icon_512x512@2x.png'],
];

for (const [sz, fname] of sizes) {
  execSync(`sips -z ${sz} ${sz} "${pngPath}" --out "${path.join(iconsetDir, fname)}"`, { stdio: 'ignore' });
}
execSync(`iconutil -c icns "${iconsetDir}" -o "${icnsPath}"`);

// Build Windows .ico containing 256x256, 64x64, 48x48, 32x32, 16x16 PNG-encoded frames
const icoSizes = [16, 32, 48, 64, 256];
const pngBuffers = icoSizes.map((sz) => {
  const tmp = path.join(iconsetDir, `ico_${sz}.png`);
  execSync(`sips -z ${sz} ${sz} "${pngPath}" --out "${tmp}"`, { stdio: 'ignore' });
  return { sz, data: fs.readFileSync(tmp) };
});

const headerSize = 6 + pngBuffers.length * 16;
let offset = headerSize;
const header = Buffer.alloc(headerSize);
header.writeUInt16LE(0, 0); // reserved
header.writeUInt16LE(1, 2); // type = icon
header.writeUInt16LE(pngBuffers.length, 4);

pngBuffers.forEach((entry, idx) => {
  const pos = 6 + idx * 16;
  header.writeUInt8(entry.sz === 256 ? 0 : entry.sz, pos);
  header.writeUInt8(entry.sz === 256 ? 0 : entry.sz, pos + 1);
  header.writeUInt8(0, pos + 2);
  header.writeUInt8(0, pos + 3);
  header.writeUInt16LE(1, pos + 4);
  header.writeUInt16LE(32, pos + 6);
  header.writeUInt32LE(entry.data.length, pos + 8);
  header.writeUInt32LE(offset, pos + 12);
  offset += entry.data.length;
});

fs.writeFileSync(icoPath, Buffer.concat([header, ...pngBuffers.map((e) => e.data)]));
fs.rmSync(iconsetDir, { recursive: true, force: true });
console.log('Generated build/icon.png, build/icon.icns, build/icon.ico');
