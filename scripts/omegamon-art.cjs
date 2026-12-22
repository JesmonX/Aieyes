// Rebuild the three atlases from the approved transparent masters and drawn poses.
// node scripts/omegamon-art.cjs [directory with the PNG masters]
const fs = require('node:fs'),
  path = require('node:path');
const sharp = require('../apps/desktop/node_modules/sharp');
const { renderIdle, exposures, blinkFrame } = require('./omegamon-idle.cjs');
const source = process.argv[2] || '.build/omega/actions';
const bare = process.argv.includes('--bare');
const output = bare ? '.build/omega/bare-v4' : '.build/omega';
const forms = ['OG', 'AS', 'MM'];
const stages = ['omegamon', 'omegamon-alter-s', 'omegamon-merciful'];
const png = async (file) =>
  sharp(path.join(source, file + '.png'))
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
const rawImage = ({ data, info }) => sharp(data, { raw: info });
const svg = (w, h, body) =>
  Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">${body}</svg>`,
  );

// Separate by connected alpha rather than fixed squares: blades can extend into
// the next column. Only the edge fringe of each solid silhouette is retained.
async function split(name) {
  const { data, info } = await png(name);
  const { width: w, height: h } = info,
    n = w * h;
  let a = new Uint8Array(n),
    ids = new Int32Array(n),
    queue = new Int32Array(n),
    groups = [];
  for (let p = 0; p < n; p++) a[p] = data[p * 4 + 3];
  const fog = a.filter((x) => x > 12 && x < 120).length > n * 0.05;
  const floor = fog ? 168 : 58;
  let id = 0;
  for (let p = 0; p < n; p++) {
    if (ids[p] || a[p] < floor) continue;
    let l = w,
      t = h,
      r = 0,
      b = 0,
      end = 1;
    queue[0] = p;
    ids[p] = ++id;
    for (let j = 0; j < end; j++) {
      let v = queue[j],
        x = v % w,
        y = Math.floor(v / w);
      l = Math.min(x, l);
      r = Math.max(x, r);
      t = Math.min(y, t);
      b = Math.max(y, b);
      for (const q of [v - 1, v + 1, v + w, v - w])
        if (!ids[q] && a[q] >= floor && Math.abs((q % w) - x) <= 1) {
          ids[q] = id;
          queue[end++] = q;
        }
    }
    if (end > 800) groups.push({ id, l, r, t, b, end });
  }
  groups.sort((a, b) => b.end - a.end);
  const count = name === 'OGgun' ? 4 : 6;
  const main = groups.slice(0, count).sort((a, b) => a.t + a.b - b.t - b.b);
  const order = (a, b) => a.l + a.r - b.l - b.r;
  const cells = [
    ...main.slice(0, count / 2).sort(order),
    ...main.slice(count / 2).sort(order),
  ];
  console.log(
    name,
    fog ? 'matte' : '',
    cells
      .map(({ l, t, r, b }) => [l, t, r - l + 1, b - t + 1].join(','))
      .join(' '),
    groups.slice(count).map((g) => g.end),
  );
  if (cells.length !== count) throw Error('Incomplete pose sheet ' + name);
  return cells.map(({ id, l, r, t, b }) => {
    const width = r - l + 1,
      height = b - t + 1;
    const pixels = Buffer.alloc(width * height * 4);
    for (let y = t; y <= b; y++)
      for (let x = l; x <= r; x++) {
        const p = y * w + x;
        if (
          ids[p] !== id &&
          (ids[p] || ![p + 1, p - 1, p + w, p - w].some((q) => ids[q] === id))
        )
          continue;
        const i = ((y - t) * width + x - l) * 4;
        data.copy(pixels, i, p * 4, p * 4 + 3);
        pixels[i + 3] = fog
          ? Math.min(255, Math.max(0, Math.round((a[p] - 143) * 3.25)))
          : a[p];
      }
    return { data: pixels, info: { width, height, channels: 4 }, l, t };
  });
}
// Unlike character sheets, detached fragments belong to their grid cell.
async function splitGrid(name) {
  const { data, info } = await png(name);
  const w = info.width / 3,
    h = info.height / 2;
  if (!Number.isInteger(w) || !Number.isInteger(h))
    throw Error('Invalid effect grid ' + name);
  for (let i = 3; i < data.length; i += 4)
    if (data[i] < 24) data.writeUInt32LE(0, i - 3);
  return Promise.all(
    Array.from({ length: 6 }, async (_, i) => {
      const tile = await sharp(data, { raw: info })
        .extract({
          left: (i % 3) * w,
          top: Math.floor(i / 3) * h,
          width: w,
          height: h,
        })
        .png()
        .toBuffer();
      return sharp(tile).trim({ threshold: 5 }).png().toBuffer();
    }),
  );
}

// Ink only the silhouette; keep the silver plates and inner feathers intact.
async function crispenOutline(buf) {
  const { data, info } = await sharp(buf)
    .raw()
    .toBuffer({ resolveWithObject: true });
  const { width: w, height: h } = info,
    out = Buffer.from(data);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = 4 * (y * w + x),
        a = data[i + 3];
      const neighbours = [
        x ? data[i - 1] : 0,
        x + 1 < w ? data[i + 7] : 0,
        y ? data[i - 4 * w + 3] : 0,
        y + 1 < h ? data[i + 4 * w + 3] : 0,
      ];
      const edge = Math.min(...neighbours),
        coverage = Math.max(...neighbours);
      if (edge > 190 || (!a && coverage < 90)) continue;
      const ink = Math.min(1, (210 - edge) / 170);
      for (const [c, value] of [36, 53, 86].entries())
        out[i + c] = Math.round(data[i + c] * (1 - ink) + value * ink);
      out[i + 3] = Math.max(a, Math.round(coverage * 0.72));
    }
  return sharp(out, { raw: info }).png().toBuffer();
}
async function load(k) {
  let art = { idle: [await png(k)] };
  for (const kind of [
    'swords',
    'gun',
    'drag',
    'moods',
    'aux',
    'between',
    'burst',
    'extra',
  ]) {
    art[kind] = await split(
      k === 'MM' &&
        kind === 'drag' &&
        fs.existsSync(path.join(source, 'MMdrag_v2.png'))
        ? 'MMdrag_v2'
        : k + kind,
    );
  }
  if (k === 'OG') {
    // A dedicated four-pose close study of the cannon. Return via the lowered muzzle.
    const [lower, aim, fire, recoil] = art.gun;
    art.gun = [art.between[3], lower, aim, fire, recoil, lower];
  }
  if (!bare) art.vfx = await splitGrid(k + 'vfx');
  const idle = art.idle[0];
  let end = idle.data.length - 1;
  while (end > 0 && idle.data[end] < 128) end -= 4;
  idle.bottom = Math.floor(end / (4 * idle.info.width)) + 1;
  return art;
}
// Eyelids stay in helmet coordinates while the fabric and feathers move.
const lids = [
  [
    'M111 140Q146 144 204 182L200 207L164 218L120 198Z M249 201L298 151L290 213L275 222Z',
    'M126 183Q153 209 193 195M257 207Q276 214 288 184',
  ],
  [
    'M202 219L281 283L277 298Q208 323 202 255Z M337 306L383 256Q379 302 345 314Z',
    'M213 264Q237 298 267 286M345 303Q365 299 374 277',
  ],
  [
    'M155 56L212 85L218 103L179 97Z M249 103L270 82L264 109L251 114Z',
    'M168 77Q180 96 205 94M253 107L264 96',
  ],
];
const timings = [
  [],
  [],
  [],
  [320, 230, 295, 220],
  [135, 125, 205, 135, 145],
  [170, 150, 260, 175],
  [225, 250, 300, 210],
  [],
  [305, 235, 285, 205],
  [],
  [],
  [300, 230, 260, 230],
  [310, 210, 290, 210],
  [65, 80, 90],
  [90, 80, 65],
];
// Pose codes refer to artwork cells in reading order. Returning to ready
// instead of idle lets the host chain any number of skills in any order.
const sequence = [
  [],
  [],
  [],
  ['b3', 'a0', 'm0', 'a0'],
  ['m5', 'a1', 'm1', 'a1', 'a5'],
  ['b2', 'a2', 'm2', 'a2'],
  ['b3', 'a3', 'm3', 'a3'],
  [],
  ['b3', 'm4', 'a4', 'm4'],
  [],
  [],
  ['d0', 'd1', 'd2', 'b4'],
  ['d3', 'd4', 'd5', 'b5'],
  [],
  [],
];
const categories = {
  x: 'extra',
  n: 'burst',
  i: 'idle',
  s: 'swords',
  g: 'gun',
  m: 'moods',
  d: 'drag',
  a: 'aux',
  b: 'between',
};
const scale = [
  { s: 0.415, g: 0.331, b: 0.414, m: 0.404, d: 0.394, a: 0.404 },
  { s: 0.423, g: 0.42, b: 0.408, m: 0.394, d: 0.39, a: 0.392 },
  { s: 0.386, g: 0.377, b: 0.376, m: 0.366, d: 0.365, a: 0.367 },
];
// Coordinate data measured on the original six-pose sheets.
const muzzles = [
  [
    [1056, 323],
    [557, 910],
    [1094, 883],
  ],
  [
    [1502, 245],
    [495, 736],
    [982, 673],
  ],
  [
    [1480, 212],
    [498, 700],
    [972, 654],
  ],
];
const tips = [
  [
    [1001, 145],
    [1441, 12],
    [498, 920],
    [1007, 937],
  ],
  [
    [552, 95],
    [1500, 195],
    [508, 763],
    [893, 897],
  ],
  [
    [935, 95],
    [1506, 17],
    [527, 894],
    [1007, 922],
  ],
];
// x is the pose origin. Lift is positive above the foot line, including the
// recoil arc. Vary exposure with the action instead of slowing every contact.
function combat(poses, ms, x, lift = [0, 0, 0, 0, 0, 0, 0, 0]) {
  return { poses: poses.split(' '), ms, x, lift };
}
const battles = [
  {
    1: combat(
      's0 s1 s2 b0 s3 s4 s5 b1',
      [85, 115, 145, 75, 115, 95, 100, 90],
      [8, 7, 4, 21, 44, 46, 24, 9],
    ),
    2: combat(
      'g1 g2 x1 g3 g4 g3 g5 b1',
      [85, 95, 130, 80, 95, 90, 125, 90],
      [8, 8, 6, 14, 4, 9, 8, 9],
    ),
    7: combat(
      'b1 a2 x3 n0 x3 a2 a5 b1',
      [80, 85, 105, 85, 95, 85, 95, 80],
      [9, 9, 8, 3, 6, 12, 12, 9],
    ),
    9: combat(
      'a5 n0 n1 n2 x0 n1 n0 b1',
      [85, 125, 75, 85, 110, 85, 105, 85],
      [9, 4, 24, 62, 82, 58, 28, 9],
      [0, 0, 6, 24, 28, 8, 0, 0],
    ),
    10: combat(
      'a5 n3 n4 n5 x4 n3 a5 b1',
      [85, 105, 85, 85, 90, 90, 115, 85],
      [9, 4, 5, 3, 6, 10, 13, 9],
    ),
  },
  {
    1: combat(
      's0 s1 s2 b0 s3 s4 s5 b1',
      [80, 120, 140, 75, 115, 95, 95, 85],
      [8, 7, 14, 34, 58, 38, 20, 9],
    ),
    2: combat(
      'g1 g2 x4 g3 g4 g3 g5 b1',
      [85, 95, 130, 80, 115, 95, 110, 85],
      [6, 5, 5, 12, 3, 8, 6, 9],
    ),
    7: combat(
      'g1 g2 g3 g4 x1 s3 s4 b1',
      [85, 90, 95, 80, 85, 110, 95, 85],
      [6, 7, 12, 4, 16, 44, 28, 9],
    ),
    9: combat(
      's4 n0 n1 n2 x2 n1 a2 b1',
      [85, 130, 80, 90, 115, 90, 105, 85],
      [7, 5, 20, 44, 54, 47, 24, 9],
      [0, 0, 12, 40, 52, 24, 0, 0],
    ),
    10: combat(
      'a5 n3 n4 x3 n5 n4 x0 b1',
      [85, 95, 100, 85, 115, 90, 115, 90],
      [7, 12, 27, 44, 33, 29, 15, 9],
      [0, 34, 68, 78, 66, 36, 0, 0],
    ),
  },
  {
    1: combat(
      's0 s1 s2 b0 s3 s4 s5 b1',
      [85, 105, 135, 75, 115, 95, 100, 90],
      [14, 10, 4, 32, 62, 48, 24, 10],
      [0, 10, 28, 23, 12, -3, 1, 0],
    ),
    2: combat(
      'g1 g2 x4 g3 g4 g3 g5 b1',
      [85, 95, 130, 80, 110, 105, 115, 90],
      [12, 11, 11, 12, 4, 8, 9, 10],
      [0, 7, 10, 13, 19, 15, 7, 0],
    ),
    7: combat(
      'a2 n1 x0 x1 x2 n2 a2 b1',
      [85, 95, 115, 90, 115, 95, 105, 85],
      [11, 8, 8, 10, 10, 4, 9, 10],
      [0, 5, 10, 12, 12, 15, 8, 0],
    ),
    9: combat(
      'a2 n0 n1 n2 a1 n2 n1 b1',
      [90, 135, 95, 95, 120, 110, 100, 85],
      [10, 16, 11, 5, 7, 5, 11, 10],
      [0, -9, 7, 23, 30, 21, 8, 0],
    ),
    10: combat(
      'a2 s1 n3 x3 n4 n5 a2 b1',
      [90, 110, 105, 85, 105, 100, 110, 85],
      [11, 16, 18, 26, 62, 48, 24, 10],
      [0, 11, 25, 23, -8, -15, -5, 0],
    ),
  },
];
const burstScale = [
  [0.39, 0.407, 0.43, 0.395, 0.398, 0.393],
  [0.412, 0.405, 0.386, 0.397, 0.404, 0.399],
  [0.407, 0.398, 0.394, 0.377, 0.415, 0.405],
];
function layout(k, row, i, pose, code) {
  const [type, idx] = code;
  const { width: w, height: h } = pose.info;
  let base = k === 2 ? 229 : 247;
  let z =
    type === 'n'
      ? burstScale[k][idx]
      : scale[k][type] || [0.15, 0.15, 0.145][k];
  let x = null;
  const track = battles[k][row];
  if (track) {
    x = track.x[i];
    base -= track.lift[i];
  }
  if (row === 4) base -= [0, 10, 30, 12, 0][i];
  if (row === 5 && i === 2 && k === 2) base -= 3;
  // Keep the helmet and torso readable when a blade or cape widens a pose.
  if (k === 0 && code === 'b1') z = 0.441;
  if (k === 0 && code === 's4') z = 0.44;
  if (k === 0 && code === 's0') z = 0.43;
  if (k === 2 && code === 's3') z = 0.406;
  if (type === 'b' && idx === '0') z = [0.405, 0.423, 0.39][k];
  if (type === 'x')
    z = [
      [0.413, 0.455, 0.45, 0.426, 0.444, 0.44],
      [0.425, 0.423, 0.4, 0.409, 0.422, 0.43],
      [0.396, 0.391, 0.409, 0.394, 0.398, 0.41],
    ][k][idx];
  if (type !== 'i') z = Math.min(z, (base - 4) / h);
  if (type === 'i')
    return {
      x: Math.round(96 - (w * z) / 2),
      y: base - Math.round(pose.bottom * z),
      z,
    };
  if (row === 11 || row === 12) {
    if (k === 2 && type === 'd') z = 0.534;
    z = Math.min(z, 185 / w, 192 / h);
    const grip =
      type === 'b'
        ? [
            [241, 229],
            [270, 258],
            [243, 246],
          ][k][idx - 4]
        : [
            [241, 209, 228, 239, 214, 224],
            [271, 264, 266, 285, 268, 261],
            [179, 170, 169, 177, 179, 176],
          ][k][idx];
    x = Math.max(3, Math.min(189 - w * z, 105 - grip * z));
    return { x: Math.round(x), y: 53, z };
  }
  if (x === null) x = Math.max(4, Math.round(96 - (w * z) / 2));
  return { x, y: base - Math.round(h * z), z };
}

const star = (x, y, size, color = '#fff') =>
  `<path transform="translate(${x} ${y}) scale(${size / 10})" fill="${color}" d="M0 -11L2 -2L9 0L2 2L0 11L-2 2L-9 0L-2 -2Z"/>`;
const circle = (x, y, r, f, s = 'none', b = 1) =>
  `<circle cx="${x}" cy="${y}" r="${r}" fill="${f}" stroke="${s}" stroke-width="${b}"/>`;
const stroke = (d, col, width) =>
  `<path d="${d}" fill="none" stroke="${col}" stroke-width="${width}" stroke-linecap="round"/>`;
const group = (x, y, a, art) =>
  `<g transform="translate(${x} ${y}) rotate(${a})">${art}</g>`;
function effects(k, row, i) {
  const color = ['#70daff', '#ff5142', '#80eeff'][k];
  let art = '';

  if (row === 4 || row === 11) {
    for (let j = 0; j < 5; j++)
      art += star(
        22 + j * 35,
        58 + ((j * 33 + i * 13) % 61),
        4 + ((j + i) % 6),
        k === 2 ? '#76efff' : '#ffd246',
      );
  }
  if (row === 12) {
    art += group(
      157,
      86 + (i % 2) * 5,
      0,
      Array.from({ length: 4 }, (_, j) =>
        group(
          0,
          0,
          90 * j,
          stroke('M2 -10Q2 -2 10 -2', '#fff', 5) +
            stroke('M2 -10Q2 -2 10 -2', '#ed3946', 3),
        ),
      ).join(''),
    );
  }
  if (row === 3 || row === 6) {
    const d =
      row === 3 ? 'M0 -10V2M0 8v1' : 'M-6 -6C-6 -15 10 -14 6 -5L0 1V3M0 9v1';
    art += group(
      165,
      62 + [3, 0, -2, 1][i],
      row === 3 ? 12 : -12,
      stroke(d, '#292547', 8) + stroke(d, '#ffdd68', 4),
    );
  }
  if (row === 8)
    for (let j = 0; j <= i && j < 3; j++)
      art += circle(150 + j * 10, 65, 3.7, 'white', '#34325e', 1.7);
  if (row === 5 && i === 2)
    art += star(141, 157, 13, color) + star(141, 157, 9);
  return svg(528, 256, art);
}
// Effects use a separate coordinate space after release. Impact centres stay
// fixed when the muzzle kicks back or the attacker settles into the next pose.
const repeat = (n, fn) => Array.from({ length: n }, (_, i) => fn(i)).join('');
const alpha = (a, body) => `<g opacity="${a}">${body}</g>`;
const shape = (d, f) => `<path fill="${f}" d="${d}"/>`;
const halo = (x, y, r) => circle(x, y, r, 'url(#shine)');
const beamPath = (d, c, b) =>
  alpha(0.19, stroke(d, c, b * 3)) +
  stroke(d, c, b) +
  stroke(d, 'white', b * 0.39);
const along = ([x, y], [u, v], fn) =>
  group(
    x,
    y,
    (Math.atan2(v - y, u - x) * 180) / Math.PI,
    fn(Math.hypot(v - y, u - x)),
  );
function flare(x, y, r, c, i = 0) {
  return group(
    x,
    y,
    i * 29,
    halo(0, 0, r * 1.3) +
      repeat(13, (j) =>
        group(
          0,
          0,
          j * 137.5,
          shape(
            `M0 -3 L${r * (0.62 + ((j * 11) % 7) * 0.095)} 0 0 3Z`,
            j % 3 ? c : 'white',
          ),
        ),
      ) +
      star(0, 0, r * 0.85) +
      circle(0, 0, r * 0.21, 'white'),
  );
}

function swordTip(k, i, code, point) {
  return point(
    code === 'b0'
      ? [
          [575, 215],
          [541, 215],
          [530, 236],
        ][k]
      : tips[k][i > 3 ? i - 2 : i - 1],
  );
}
function missiles(i, point) {
  if (i < 2) return '';
  const c = '#ff932f';
  if (i >= 6) return '';
  const tubes =
    i === 2
      ? [
          [822, 616],
          [866, 603],
        ].map(point)
      : [];
  const routes = [
    [
      [142, 69],
      [211, 33],
      [304, 35],
      [409, 107],
    ],
    [
      [159, 76],
      [238, 63],
      [348, 78],
      [427, 123],
    ],
  ];
  let out = '';
  for (const [n, path] of routes.entries()) {
    const step = i - 2;
    const start = i === 2 ? tubes[n] : path[step - 1];
    const end = path[step];
    if (i === 2) out += flare(...start, 12, c, i);
    else {
      // A fading, continuous smoke ribbon passes through each previous waypoint.
      out += repeat(step, (h) => {
        const a = path[h],
          b = path[h + 1];
        const d =
          'M' +
          a.join(' ') +
          ' Q' +
          (a[0] + b[0]) / 2 +
          ' ' +
          ((a[1] + b[1]) / 2 - 6) +
          ' ' +
          b.join(' ');
        return alpha(
          0.79 / (step - h),
          stroke(d, '#84a6cc', 7) +
            stroke(d, '#fafaff', 3) +
            repeat(11, (j) =>
              circle(
                a[0] + ((b[0] - a[0]) * j) / 11,
                a[1] + ((b[1] - a[1]) * j) / 11 - 3 + 3 * Math.cos(j * 4),
                6 + ((j * 7) % 5),
                'url(#smoke)',
              ),
            ),
        );
      });
    }
    out += along(start, end, (d) =>
      group(
        d,
        0,
        0,
        halo(-14, 0, 17) +
          shape('M-12 -4L-31 0 -12 4Z', '#ff9517') +
          shape('M-9 -3L-23 0 -9 3Z', 'white') +
          shape('M-13 -8L-4 -4V4L-13 8Z', '#5070ad') +
          shape('M-12 -4H5L13 0 5 4H-12Z', '#203449') +
          shape('M-10 -3H4V3H-10Z', '#f4ffff') +
          shape('M4 -3L12 0 4 3Z', '#ff4537') +
          stroke('M-6 2H4', '#8597ab', 2),
      ),
    );
  }
  return out;
}
function definitions(c) {
  return `<defs>
 <radialGradient id="shine"><stop stop-color="white"/><stop offset=".3" stop-color="${c}" stop-opacity=".86"/><stop offset="1" stop-color="${c}" stop-opacity="0"/></radialGradient>
 <radialGradient id="smoke"><stop stop-color="#fff"/><stop offset="1" stop-color="#e0f5ff" stop-opacity="0"/></radialGradient>
 </defs>`;
}
// The bitmap layer uses local coordinates until release, then world coordinates.
const extraPorts = [
  { x1: [961, 272] },
  { x3: [470, 800], x4: [1002, 813] },
  { x1: [979, 194], x2: [1484, 199], x4: [992, 759] },
];
function port(k, code, point) {
  const mark =
    extraPorts[k][code] || (code[0] === 'g' && muzzles[k][Number(code[1]) - 2]);
  return mark ? point(mark) : null;
}
async function combatLayers(k, row, i, code, point, art) {
  const front = [],
    back = [];
  let accents = '';
  const tint = ['#ffc444', '#ff4535', '#85eeff'][k];
  const muzzle = port(k, code, point);
  function spark(p, r) {
    accents += flare(...p, r, tint, i);
  }
  // Clamp the full rotated layer, never crop protruding blade tips or debris.
  async function sprite(
    id,
    x,
    y,
    width,
    height,
    angle = 0,
    behind = false,
    mirror = false,
  ) {
    const brush = sharp(art.vfx[id]).resize(
      Math.round(width),
      Math.round(height),
      { fit: 'fill' },
    );
    if (mirror) brush.flop();
    let input = await brush.png().toBuffer();
    if (angle)
      input = await sharp(input)
        .rotate(angle, { background: '#00000000' })
        .png()
        .toBuffer();
    const m = await sharp(input).metadata();
    const left = Math.max(
      2,
      Math.min(526 - m.width, Math.round(x - m.width / 2)),
    );
    const top = Math.max(
      2,
      Math.min(254 - m.height, Math.round(y - m.height / 2)),
    );
    (behind ? back : front).push({ input, left, top });
  }
  async function beam(p, q, power) {
    const dx = q[0] - p[0],
      dy = q[1] - p[1];
    await sprite(
      2,
      (p[0] + q[0]) / 2,
      (p[1] + q[1]) / 2,
      Math.hypot(dx, dy),
      power,
      (Math.atan2(dy, dx) * 180) / Math.PI,
    );
    spark(p, 12);
  }
  function ray(p, q, w) {
    accents += beamPath(`M${p.join(' ')}L${q.join(' ')}`, '#70eaff', w);
    spark(p, w + 3);
  }
  if (!i) return { front, back };
  if (row === 1) {
    if (i < 3) spark(swordTip(k, i, code, point), i * 5);
    else if (i <= 5 && (k !== 1 || i < 5)) {
      const [x, y] = swordTip(k, i, code, point);
      const size = i === 3 ? 0.65 : i === 4 ? 1 : 0.72;
      if (k === 0)
        await sprite(
          0,
          x + 21 * size,
          y - 90 * size + (i === 3 ? 15 : 0),
          123 * size,
          186 * size,
          0,
          false,
          true,
        );
      if (k === 1) await sprite(0, x + 37, y, 107, 53);
      if (k === 2)
        await sprite(
          0,
          x + 48 * size,
          y - 18 * size,
          190 * size,
          82 * size,
          -9,
          false,
          true,
        );
    } else if (i < 7 || k !== 1) {
      const size = i === 7 ? 32 : i === 6 ? 74 : 108;
      await sprite(
        k === 0 ? 1 : 4,
        k === 1 ? 354 : 277,
        k === 0 ? 155 - (i - 5) * 24 : 150,
        size,
        size * 0.76,
      );
    }
  } else if (row === 2) {
    if (i < 3) spark(muzzle, i * 9);
    else if (k === 0) {
      if (i < 6) {
        const x = [0, 0, 0, 248, 343, 442][i];
        await sprite(2, x - 36, [0, 0, 0, 145, 132, 112][i], 122, 58, -8);
        spark(muzzle, 18 - (i - 3) * 6);
      } else if (i === 6) await sprite(3, 442, 112, 150, 144);
      else
        for (let j = 0; j < 4; j++)
          await sprite(3, 393 + 31 * j, 140 + 17 * (j % 2), 22, 29, 51 * j);
    } else if (k === 1) {
      if (i < 6)
        await beam(
          muzzle,
          i === 3 ? [324, 141] : [442, 111],
          [0, 0, 0, 41, 82, 40][i],
        );
      if (i >= 4) {
        const size = [0, 0, 0, 0, 76, 120, 145, 70][i];
        await sprite(i < 7 ? 3 : 4, 442, 111, size, size);
      }
    } else {
      const hit = [442, 85];
      if (i < 6) ray(muzzle, i === 3 ? [337, 103] : hit, i === 4 ? 10 : 6);
      if (i >= 4 && i < 7) {
        const w = [0, 0, 0, 0, 132, 221, 115][i];
        await sprite(1, 442 - w * 0.3, 85, w, w * 0.46);
      }
      if (i === 7) await sprite(4, 443, 103, 106, 76);
    }
  } else if (k === 0) {
    if (row === 10) {
      accents += missiles(i, point);
      if (i === 6) await sprite(5, 439, 137, 162, 143);
      if (i === 7) await sprite(1, 439, 115, 95, 83);
    } else if (i < 7) {
      const rush = row === 9;
      const x = rush
        ? [0, 158, 200, 239, 253, 232, 180][i]
        : [0, 161, 165, 168, 166, 165, 160][i];
      const h = [0, 38, 87, 119, 136, 90, 42][i];
      await sprite(4, x, rush ? 159 : 154, h * 0.69, h);
      if (i === (rush ? 4 : 3)) spark([x + 33, 150], 37);
    }
  } else if (k === 1) {
    if (row === 7) {
      if (i === 1) spark(muzzle, 16);
      if (i === 2) await beam(muzzle, [339, 149], 46);
      if (i === 3) await sprite(3, 339, 149, 81, 81);
      if (i === 4) spark(point([1005, 301]), 15);
      if (i === 5) await sprite(0, 295, 148, 104, 48);
      if (i === 6) await sprite(4, 361, 148, 74, 55);
    } else if (row === 9) {
      if (i === 1) spark(point([355, 441]), 10);
      if (i >= 2 && i <= 4) {
        const [x, y] = point(
          i === 2 ? [976, 164] : i === 3 ? [1320, 10] : [1325, 11],
        );
        await sprite(1, x + 28, (y + 226) / 2, 104, 226 - y, 0, false, true);
      }
      if (i === 5 || i === 6)
        await sprite(4, 223, 120 - (i - 5) * 30, 92, i === 5 ? 119 : 57);
    } else {
      if (i === 2) spark(point([971, 843]), 15);
      if (i === 3 || i === 4)
        await beam(
          i === 3 ? muzzle : point([1474, 772]),
          [406, 194],
          i === 3 ? 52 : 80,
        );
      if (i >= 3 && i < 7)
        await sprite(
          i === 6 ? 4 : 5,
          406,
          191,
          [0, 0, 0, 96, 169, 207, 114][i],
          i === 6 ? 43 : 87,
        );
    }
  } else if (row === 7 && i < 7) {
    const hit = [445, 125],
      w = [0, 40, 74, 96, 96, 75, 41][i];
    // Both projections use the same aimed master; scale their ports with it.
    const pose = art.extra[1];
    const ghost = await rawImage(pose)
      .resize(w)
      .tint('#a8f0ff')
      .linear([0.73, 0.73, 0.73, 0.82], [65, 65, 65, 0])
      .png()
      .toBuffer();
    for (const cy of [57, 199]) {
      const left = 239 - Math.round(w / 2),
        top = cy - Math.round((w * pose.info.height) / pose.info.width / 2);
      back.push({ input: ghost, left, top });
      const p = [
        left + ((979 - pose.l) * w) / pose.info.width,
        top + ((194 - pose.t) * w) / pose.info.width,
      ];
      if (i >= 3 && i <= 5) ray(p, i === 3 ? [365, (p[1] + 125) / 2] : hit, 4);
      else spark(p, 8);
    }
    if (i === 3 || i === 4) ray(muzzle, i === 3 ? [369, 120] : hit, 8);
    if (i >= 4)
      await sprite(
        5,
        ...hit,
        [0, 0, 0, 0, 96, 153, 85][i],
        [0, 0, 0, 0, 69, 112, 62][i],
      );
  } else if (row === 9) {
    const size = [0, 79, 145, 205, 238, 220, 166, 89][i];
    await sprite(2, 120, 127, size, size, i * 90, true);
    if (i < 7)
      spark(
        point(
          [
            [0, 0],
            [289, 207],
            [770, 158],
            [1292, 162],
            [805, 190],
            [1292, 162],
            [770, 158],
          ][i],
        ),
        i === 4 ? 23 : 11,
      );
  } else if (row === 10) {
    if (i < 4)
      spark(
        point(
          [
            [0, 0],
            [920, 104],
            [258, 503],
            [269, 514],
          ][i],
        ),
        i === 3 ? 8 : 6,
      );
    else if (i < 6)
      await sprite(3, 271, 128, i === 4 ? 132 : 86, i === 4 ? 220 : 177, -18);
    else
      await sprite(
        4,
        278,
        120 + (i - 6) * 22,
        i === 6 ? 123 : 66,
        i === 6 ? 92 : 45,
        25,
      );
  }
  if (accents)
    front.push({ input: svg(528, 256, definitions(tint) + accents) });
  return { front, back };
}
async function reflect(input, k, r, i, point, x, y, code) {
  if (!battles[k][r] || i < 1 || i > 5) return input;
  const c = k === 1 ? '#ff663d' : k === 2 || r === 2 ? '#68eaff' : '#ffac39';
  const [w, h] = await sharp(input)
    .metadata()
    .then((m) => [m.width, m.height]);
  const target =
    port(k, code, point) ??
    (k === 2 && r === 9
      ? [x + w * 0.52, y + h * 0.33]
      : [x + w * 0.84, y + h * 0.48]);
  const [u, v] = [target[0] - x, target[1] - y];
  const intensity = [0, 0.08, 0.18, 0.37, 0.32, 0.14][i];
  const light = svg(w, h, definitions(c) + alpha(intensity, halo(u, v, 136)));
  const mask = await sharp(light)
    .composite([{ input, blend: 'dest-in' }])
    .png()
    .toBuffer();
  return sharp(input)
    .composite([{ input: mask, blend: 'screen' }])
    .png()
    .toBuffer();
}

const empty = (width, height) =>
  sharp({ create: { width, height, channels: 4, background: '#00000000' } });
async function render(k) {
  const name = forms[k],
    stageId = stages[k],
    directory = path.join(output, k + '-' + stageId);
  fs.mkdirSync(directory, { recursive: true });
  const art = await load(name);
  const atlas = [];
  const tracks = battles[k];
  const rows = sequence.map((poses, r) => tracks[r]?.poses || poses);
  const durations = timings.map((ms, r) => tracks[r]?.ms || ms);
  durations[0] = exposures[k];
  rows[13] = ['b3', k === 0 ? 'x2' : 'x5', 'a5'];
  rows[14] = rows[13].slice().reverse();
  if (k === 0) rows[5] = ['b2', 'a2', 'x5', 'a2'];
  rows[0] = Array(durations[0].length).fill('i0');
  for (let r = 0; r < sequence.length; r++) {
    const n = rows[r].length;
    if (
      !n ||
      n > 8 ||
      durations[r].length !== n ||
      (tracks[r] && (tracks[r].x.length !== n || tracks[r].lift.length !== n))
    )
      throw new Error('Incomplete track ' + name + ' row ' + r);
    for (let i = 0; i < rows[r].length; i++) {
      const code = rows[r][i],
        pose = art[categories[code[0]]][+code[1]];
      const { x, y, z } = layout(k, r, i, pose, code);
      const point = ([a, b]) => [x + (a - pose.l) * z, y + (b - pose.t) * z];
      let im = rawImage(r === 0 ? renderIdle(pose, k, i) : pose);
      if (!r && i === blinkFrame) {
        const [mask, slash] = lids[k];
        const closed = svg(
          1254,
          1254,
          group(
            500,
            250,
            0,
            `<path d="${mask}" fill="${['#d4d9e8', '#cfd5e4', '#dce8f8'][k]}"/>` +
              stroke(slash, '#1c192c', 7),
          ),
        );
        im = sharp(
          await im
            .composite([{ input: closed }])
            .png()
            .toBuffer(),
        );
      }
      let input = await im
        .resize(Math.round(pose.info.width * z))
        .png()
        .toBuffer();
      if (k === 2) input = await crispenOutline(input);
      const lit = bare
        ? input
        : await reflect(input, k, r, i, point, x, y, code);
      const { front, back } = bare
        ? { front: [], back: [] }
        : tracks[r]
          ? await combatLayers(k, r, i, code, point, art)
          : { front: [{ input: effects(k, r, i) }], back: [] };
      // Align the rendered alpha, not the transparent padding of each master.
      let top = y;
      if (!r || r >= 13) {
        const { data, info } = await sharp(input)
          .extractChannel(3)
          .raw()
          .toBuffer({ resolveWithObject: true });
        let end = data.length - 1;
        while (end > 0 && !data[end]) end--;
        top = (k === 2 ? 229 : 247) - Math.floor(end / info.width) - 1;
      }
      const frame = await empty(528, 256)
        .composite([...back, { input: lit, left: x, top }, ...front])
        .png()
        .toBuffer();
      atlas.push({ input: frame, left: i * 528, top: r * 256 });
      if (k === 0 && !r && !i)
        await sharp(input)
          .resize(180, 180, { fit: 'contain', background: '#00000000' })
          .png()
          .toFile(path.join(output, 'rookie-omegamon.png'));
    }
  }
  await empty(4224, 256 * rows.length)
    .composite(atlas)
    .png()
    .toFile(path.join(directory, 'sheet.png'));
  const manifest = {
    stageId,
    columns: 8,
    rows: rows.length,
    cellWidth: 528,
    cellHeight: 256,
    anchorWidth: 192,
    anchorHeight: 208,
    anchorX: 0,
    anchorY: 48,
    rowFrames: rows.map((row) => row.length),
    rowDurationsMs: durations,
    dragRow: 11,
    alternateDragRow: 12,
    workEntryRow: 13,
    workExitRow: 14,
  };
  fs.writeFileSync(
    path.join(directory, 'stage.json'),
    JSON.stringify(manifest),
  );
}
(async () => {
  for (let k = 0; k < 3; k++) await render(k);
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
