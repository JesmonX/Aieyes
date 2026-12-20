// Rebuild the three atlases from the approved transparent masters and drawn poses.
// node scripts/omegamon-art.cjs [directory with the PNG masters]
const fs = require('node:fs'),
  path = require('node:path');
const sharp = require('../apps/desktop/node_modules/sharp');
const { renderIdle, exposures, blinkFrame } = require('./omegamon-idle.cjs');
const source = process.argv[2] || '.build/omega/actions';
const output = '.build/omega';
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
  ]) {
    art[kind] = await split(k + kind);
  }
  if (k === 'OG') {
    // A dedicated four-pose close study of the cannon. Return via the lowered muzzle.
    const [lower, aim, fire, recoil] = art.gun;
    art.gun = [art.between[3], lower, aim, fire, recoil, lower];
  }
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
  [82, 112, 154, 56, 68, 85, 104, 85],
  [87, 91, 142, 59, 69, 79, 101, 85],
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
  [65, 95],
  [105, 65],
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
  ['b3', 'a5'],
  ['a5', 'b3'],
];
const categories = {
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
      timings[1],
      [8, 7, 4, 21, 46, 49, 25, 9],
    ),
    2: combat('g1 g2 g2 g3 g4 g3 g5 b1', timings[2], [8, 8, 8, 14, 4, 9, 8, 9]),
    7: combat(
      'b1 a2 a4 n0 a2 b2 a5 b1',
      [78, 85, 106, 62, 74, 80, 95, 78],
      [9, 9, 8, 3, 6, 12, 12, 9],
    ),
    9: combat(
      'a5 n0 n1 n2 n2 n1 n0 b1',
      [84, 131, 68, 54, 68, 78, 110, 86],
      [9, 4, 26, 75, 101, 76, 37, 9],
      [0, 0, 5, 26, 34, 6, 0, 0],
    ),
    10: combat(
      'a5 n3 n4 n5 n4 n3 a5 b1',
      [86, 108, 78, 70, 75, 85, 100, 80],
      [9, 4, 5, 3, 6, 10, 13, 9],
    ),
  },
  {
    1: combat(
      's0 s1 s2 b0 s3 s4 s5 b1',
      [75, 125, 150, 61, 59, 90, 92, 82],
      [8, 7, 15, 36, 63, 40, 20, 9],
    ),
    2: combat(
      'g1 g2 g2 g3 g4 g3 g5 b1',
      [85, 87, 136, 54, 68, 82, 96, 76],
      [6, 5, 5, 12, 3, 8, 6, 9],
    ),
    7: combat(
      'g1 g2 g3 g4 s2 s3 s4 b1',
      [90, 94, 68, 71, 85, 65, 92, 86],
      [6, 7, 12, 4, 12, 44, 30, 9],
    ),
    9: combat(
      's4 n0 n1 n2 n2 n1 a2 b1',
      [91, 146, 67, 60, 78, 74, 110, 85],
      [7, 5, 20, 44, 54, 47, 24, 9],
      [0, 0, 11, 44, 52, 24, 0, 0],
    ),
    10: combat(
      'a5 n3 n4 n4 n5 n4 n0 b1',
      [85, 99, 100, 58, 72, 78, 115, 94],
      [7, 12, 27, 44, 33, 29, 15, 9],
      [0, 37, 72, 83, 70, 38, 0, 0],
    ),
  },
  {
    1: combat(
      's0 s1 s2 b0 s3 s4 s5 b1',
      [87, 103, 137, 58, 63, 86, 100, 90],
      [16, 10, 4, 36, 70, 52, 26, 10],
      [0, 10, 28, 23, 12, -3, 1, 0],
    ),
    2: combat(
      'g1 g2 g2 g3 g4 g3 g5 b1',
      [88, 92, 134, 56, 74, 95, 110, 90],
      [12, 11, 11, 12, 4, 8, 9, 10],
      [0, 7, 10, 13, 19, 15, 7, 0],
    ),
    7: combat(
      'g1 g2 g2 g3 g3 g4 g5 b1',
      [86, 103, 120, 65, 74, 80, 106, 85],
      [11, 8, 8, 10, 10, 4, 9, 10],
      [0, 5, 10, 12, 12, 15, 8, 0],
    ),
    9: combat(
      'a2 n0 n1 n2 a1 n2 n1 b1',
      [92, 145, 90, 77, 100, 112, 99, 85],
      [10, 16, 11, 5, 7, 5, 11, 10],
      [0, -9, 7, 23, 30, 21, 8, 0],
    ),
    10: combat(
      'a2 s1 n3 n3 n4 n5 a2 b1',
      [96, 118, 108, 77, 62, 106, 113, 90],
      [11, 17, 20, 29, 72, 55, 26, 10],
      [0, 11, 25, 30, -8, -15, -5, 0],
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
  if (type === 'i' && k === 2) base = 232;
  if (type === 'i')
    return { x: Math.round(96 - (w * z) / 2), y: base - Math.round(h * z), z };
  if (row === 11 || row === 12) {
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
            [255, 259, 240, 254, 250, 268],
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
function effects(k, row, i, code, point) {
  const color = ['#70daff', '#ff5142', '#80eeff'][k];
  let art = '';
  if (battles[k][row]) return combatEffects(k, row, i, code, point);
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
const ring = (x, y, w, h, c, b = 1.5) =>
  `<ellipse cx="${x}" cy="${y}" rx="${w}" ry="${h}" stroke="${c}" stroke-width="${b}" fill="none"/>`;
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
const snow = (x, y, a, r) =>
  group(
    x,
    y,
    a,
    repeat(6, (j) =>
      group(0, 0, j * 60, stroke(`M0 0V-${r}m-4 2 4 4 4 -4`, '#e4fcff', 1.6)),
    ),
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

function shards(x, y, r, c, t) {
  return group(
    x,
    y,
    0,
    repeat(19, (j) =>
      group(
        0,
        0,
        j * 137.5 + t * 3,
        group(
          r * (0.26 + ((j * 7) % 11) / 14),
          0,
          13 * j + t * 12,
          j % 4
            ? shape('M-9 0L2 -3 11 0 1 3Z', c) +
                shape('M-9 0L2 -3 11 0Z', '#fff')
            : star(0, 0, 6),
        ),
      ),
    ),
  );
}

function plume(x, y, r, t) {
  return group(
    x,
    y,
    t * 16,
    halo(0, 0, r * 1.6) +
      repeat(13, (j) =>
        group(
          0,
          0,
          j * 137.5,
          circle(
            r * 0.62,
            0,
            r * (0.22 + (j % 4) * 0.058),
            j % 2 ? '#ab3844' : '#6a3747',
          ) +
            shape(
              `M0 -6L${r * (1.04 + (j % 4) * 0.12)} -10L${r * 0.61} 8Z`,
              j % 2 ? '#ff6024' : '#ffbe34',
            ),
        ),
      ) +
      repeat(9, (j) =>
        group(
          0,
          0,
          j * 137.5,
          circle(r * 0.49, 0, r * (0.41 + (j % 3) * 0.06), 'url(#heat)') +
            shape(
              `M0 -5L${r * (1.02 + (j % 3) * 0.14)} -7L${r * 0.52} 4Z`,
              '#ff9a20',
            ),
        ),
      ) +
      flare(0, 0, r * 0.6, '#ffe73b', t),
  );
}
// The three forms share registration points, not weapon trails or hit sprites.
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
const scaleGroup = (x, y, body) =>
  `<g transform="scale(${x} ${y})">${body}</g>`;

// Grey Sword leaves a thick wake of hot metal, with embers peeling upwards.
function embers(x, y, i, amount = 16) {
  return repeat(amount, (j) => {
    const age = i - 3,
      dx = ((j * 29) % 74) - 29 + age * ((j % 5) + 1) * 3,
      dy = ((j * 47) % 99) - 46 - age * (4 + (j % 6));
    return group(
      x + dx,
      y + dy,
      -36 - (j % 6) * 9,
      shape(`M-${4 + (j % 9)} 0L2 -2L5 1L0 2Z`, j % 3 ? '#ff7c21' : '#ffe996'),
    );
  });
}
function greySword(i, code, point) {
  if (!i) return '';
  if (i >= 6) return alpha(i === 6 ? 0.83 : 0.37, embers(239, 162, i));
  const [x, y] = swordTip(0, i, code, point);
  if (i < 3)
    return group(
      x,
      y,
      i === 1 ? -32 : -58,
      halo(0, 0, 18) +
        shape('M-39 0L-4 -2L0 -12L3 -2L12 0L3 2L0 12L-4 2Z', '#fff5a4'),
    );
  // The forward edge terminates on the sword. The ragged inner tongues
  // lengthen as the blade travels, then detach from its tip.
  const q = i === 3 ? 0.58 : 1;
  const trail = group(
    x,
    y,
    0,
    scaleGroup(
      q,
      q,
      shape(
        'M0 0C50 -68 45 -161 -96 -192C-64 -181 -60 -163 -62 -161L-88 -171Q-30 -126 -56 -114Q-29 -106 -29 -64L-42 -79Q-26 -37 0 0Z',
        'url(#forge)',
      ) +
        shape(
          'M0 0C45 -76 29 -150 -76 -184Q-18 -142 -34 -128L-51 -143Q-14 -103 -25 -83L-16 -91Q-3 -78 -17 -44Z',
          '#ffab20',
        ) +
        shape(
          'M0 0Q53 -107 -65 -177Q-19 -144 -13 -112L-25 -123Q-1 -92 -9 -70L-1 -80Q7 -36 0 0Z',
          '#fff897',
        ) +
        stroke('M0 0C46 -80 32 -158 -96 -192', '#fffbe0', 3.6) +
        stroke('M22 -20Q77 -128 -42 -181', '#ffad26', 2.3) +
        shape('M39 -61Q62 -121 22 -145Q55 -105 39 -61Z', '#ffe989'),
    ),
  );
  return (
    alpha(i === 5 ? 0.59 : 1, trail) + halo(x, y, 13) + embers(240, 149, i)
  );
}
// A solid ice round leaves the barrel, then fractures into large, asymmetric
// facets. The fragments fall under gravity rather than orbiting the shooter.
function iceChip(x, y, a, w, h) {
  return group(
    x,
    y,
    a,
    scaleGroup(
      w / 10,
      h / 40,
      shape('M-8 3L-10 -19L0 -40L10 -17L6 3Z', '#2750bf') +
        shape('M-8 0L-9 -19L0 -39L-2 -12Z', '#95f6ff') +
        shape('M0 -39L9 -17L-2 -12Z', '#faffff') +
        shape('M-2 -12L9 -17L4 1L-8 0Z', '#529aff') +
        stroke('M-9 -19L-2 -12L9 -17', '#ddffff', 1.3),
    ),
  );
}
function iceRound(i, code, point) {
  if (!i) return '';
  if (i === 6)
    return group(
      442,
      112,
      0,
      halo(0, 0, 71) +
        [
          [-20, 12, -69, 10, 51],
          [-13, 1, -31, 15, 70],
          [0, 8, 5, 16, 81],
          [14, 6, 41, 12, 60],
          [19, 13, 75, 10, 47],
          [2, 24, 112, 10, 38],
          [-9, 12, -134, 9, 44],
          [0, 25, 168, 9, 30],
        ]
          .map((v) => iceChip(...v))
          .join('') +
        iceChip(-8, 29, -18, 16, 66) +
        iceChip(6, 21, 34, 11, 45),
    );
  if (i === 7)
    return alpha(
      0.75,
      repeat(14, (j) =>
        iceChip(
          380 + ((j * 39) % 122),
          97 + ((j * j * 9) % 99),
          j * 103,
          3 + (j % 4),
          10 + (j % 5) * 3,
        ),
      ),
    );
  const [x, y] = point(muzzles[0][+code[1] - 2]);
  if (i <= 2)
    return group(
      x,
      y,
      0,
      halo(0, 0, 26) +
        snow(0, 0, i * 22, 9 * i) +
        repeat(6, (j) =>
          iceChip(
            Math.cos(j * 1.047) * (44 - 10 * i),
            Math.sin(j * 1.047) * (44 - 10 * i),
            j * 60 - 90,
            3,
            10,
          ),
        ),
    );
  const head = [245, 343, 442][i - 3],
    height = [145, 132, 112][i - 3];
  const length = [53, 104, 139][i - 3];
  return (
    group(
      x,
      y,
      0,
      alpha((6 - i) / 4, ring(3, 0, 6, 28, '#c6ffff', 3) + snow(0, 0, 32, 11)),
    ) +
    group(
      head,
      height,
      -9,
      halo(0, 0, 41) +
        repeat(9, (j) =>
          shape(
            `M-7 ${j * 5 - 20}L-${length * (0.55 + ((j * 13) % 8) / 16)} ${j * 7 - 30}L0 ${j * 4 - 11}Z`,
            ['#3462da', '#80eaff', '#efffff'][j % 3],
          ),
        ) +
        shape('M-29 0L-17 -22L7 -25L29 -7L28 9L7 24L-17 19Z', '#2040ae') +
        shape('M-24 0L-16 -21L8 -23L27 -7L20 13L4 21L-16 16Z', '#57b3ff') +
        shape('M-16 -21L9 -23L27 -7L9 -12L-17 1Z', '#cdffff') +
        shape('M27 -7L22 13L5 21L12 3Z', '#a3fdff') +
        snow(0, 0, i * 7, 16) +
        repeat(6, (j) => iceChip(-24 - j * 7, j % 2 ? 24 : -20, 73, 2, 7 + j)),
    )
  );
}
function blastCloud(i) {
  const ash = i === 7;
  return group(
    439,
    137,
    0,
    repeat(9, (j) =>
      group(
        0,
        ash ? -13 : 0,
        j * 137,
        circle(ash ? 42 : 29, 0, 16 + (j % 5), ash ? '#51506a' : '#762d2b') +
          circle(ash ? 38 : 25, 0, 12 + (j % 6), ash ? '#87798a' : '#f3471d') +
          shape('M11 6L66 -9L27 9Z', ash ? '#f88749' : '#ffbf27'),
      ),
    ) + (ash ? embers(-23, 1, 5, 10) : plume(0, 0, 41, i)),
  );
}

function shield(i, point, rush) {
  if (!i || i === 7) return '';
  const c = '#ffac20';
  if (rush) {
    const centre = [
      null,
      [399, 253],
      [944, 252],
      [1460, 222],
      [1460, 222],
      [944, 252],
      [399, 253],
    ][i];
    const [x, y] = point(centre);
    return (
      halo(x, y, 27) +
      star(x, y, 11) +
      (i >= 2 && i <= 4
        ? alpha(
            0.95,
            group(
              x,
              y,
              0,
              ring(13, 0, 23, 66, c, 3) +
                ring(19, 0, 20, 56, 'white') +
                stroke('M-46 -43Q50 -78 32 12', c, 4),
            ),
          )
        : '') +
      (i === 4 ? flare(x + 36, y, 43, c, i) : '') +
      (i >= 4
        ? alpha(
            i === 6 ? 0.35 : 0.88,
            shards(290, 150, 33 + 14 * (i - 4), c, i),
          )
        : '')
    );
  }
  const r = [0, 19, 42, 61, 57, 41, 24][i];
  const x = [0, 161, 165, 170, 166, 167, 165][i];
  const y = 151;
  return alpha(
    i === 6 ? 0.35 : 1,
    group(
      x,
      y,
      -7,
      halo(0, 0, r * 0.8) +
        `<g transform="scale(${r / 60})">${
          ring(0, 0, 30, 70, c, 4) +
          ring(0, 0, 26, 65, '#fff', 2) +
          ring(0, 0, 13, 30, '#fff7ac', 3) +
          repeat(
            8,
            (j) =>
              `<g transform="scale(.43 1) rotate(${j * 45})">${shape('M-9 -36L0 -59 9 -36Z', '#ffd451')}</g>`,
          )
        }</g>`,
    ) +
      (i === 3 ? flare(x + 27, y - 10, 41, c, i) : '') +
      (i > 2 ? shards(203, 143, 10 * i, c, i) : ''),
  );
}
function missiles(i, point) {
  if (i < 2) return '';
  const c = '#ff932f';
  if (i >= 6) return blastCloud(i);
  const tubes = [
    [822, 616],
    [866, 603],
  ].map(point);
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
// Alter-S. Forked wolf blade, broken voltage traces and a hot plasma core.
// Each channel has persistent branches; only the small kinks flicker.
const voltage = (d, w = 3) =>
  stroke(d, '#761342', w + 3) +
  stroke(d, '#ff3058', w + 1) +
  stroke(d, '#fff7b1', w * 0.5);
function arcFlash(x, y, phase, size) {
  return group(
    x,
    y,
    0,
    scaleGroup(
      size,
      size,
      halo(0, 0, 53) +
        repeat(5, (j) =>
          group(
            0,
            0,
            j * 72 + phase * 11,
            shape('M0 -5L32 -17L24 -9L55 -14L12 6Z', '#ff244b') +
              shape('M0 0L29 -14L16 -4L48 -11L9 3Z', '#ffd960') +
              stroke('M4 0L24 -11L18 -4L39 -9', 'white', 1.5),
          ),
        ) +
        shape('M-17 -6L-5 -8L5 -25L7 -5L27 4L6 5L-4 24L-6 5Z', '#fff9d1'),
    ),
  );
}
function shortCircuit(p, i, scale = 1) {
  return group(
    ...p,
    0,
    scaleGroup(
      scale,
      scale,
      halo(0, 0, 29) +
        repeat(3, (j) =>
          group(
            0,
            0,
            120 * j + 36 * i,
            voltage('M0 0L9 -12L11 -4L26 -17L20 -6L36 -12', 2),
          ),
        ) +
        shape('M-10 2L2 -15L0 -3L12 -4L-5 13L0 2Z', '#fffbe4'),
    ),
  );
}
function plasma(p, hit, i, power) {
  return (
    along(p, hit, (d) => {
      const spike = (sign, n) =>
        group(
          0,
          0,
          0,
          scaleGroup(
            1,
            sign,
            shape(
              `M0 0L${d * 0.19} -${power}L${d * 0.14} -${power * 1.9}L${d * 0.67} -${power * 0.7}L${d * 0.54} -${power * 1.65}L${d} 0Z`,
              '#ff143d',
            ) +
              voltage(
                'M0 0' +
                  repeat(
                    11,
                    (j) =>
                      ' L' +
                      ((j + 1) * d) / 12 +
                      ' -' +
                      (power * 0.68 + ((7 * j * j + 5 * i + n * j) % 19)),
                  ) +
                  'L' +
                  d +
                  ' 0',
                2.3,
              ),
          ),
        );
      return (
        alpha(0.34, stroke('M0 0H' + d, '#ff185f', power * 3.2)) +
        spike(1, 5) +
        spike(-1, 9) +
        shape(
          `M0 0L${d * 0.23} -${power * 0.8}L${d} -4L${d} 4L${d * 0.25} ${power * 0.8}Z`,
          '#ff9626',
        ) +
        stroke('M0 0H' + d, '#fff5a6', power * 0.86) +
        stroke('M0 0H' + d, '#fff', power * 0.43) +
        repeat(5, (j) =>
          group(
            (0.09 + 0.17 * j) * d,
            0,
            0,
            shape('M-14 -17L-1 0L-14 17L4 0Z', j % 2 ? '#ffb526' : '#fff5c2'),
          ),
        )
      );
    }) + arcFlash(...p, i, 0.46)
  );
}
function fracture(x, y, t, s = 1) {
  return group(
    x,
    y,
    0,
    scaleGroup(
      s,
      s,
      alpha(
        t === 2 ? 0.46 : 0.95,
        repeat(7, (j) =>
          group(
            0,
            0,
            j * 51 + 9,
            voltage(
              t === 0
                ? 'M0 0L24 -8L19 0L40 -9'
                : t === 1
                  ? 'M14 3L36 -11L28 0L61 -12L50 -2L72 -6'
                  : 'M42 -8L58 -17L52 -6L78 -18',
              t === 2 ? 1.5 : 3,
            ) +
              shape(
                'M25 1L39 12L33 3L51 9L41 -1Z',
                j % 2 ? '#ff275f' : '#ffb826',
              ),
          ),
        ),
      ) +
        (t === 0
          ? arcFlash(0, 0, 1, 0.82)
          : t === 1
            ? arcFlash(0, 0, 2, 0.45)
            : ''),
    ),
  );
}
function greyCannon(i, code, point) {
  if (!i) return '';
  const hit = [442, 111];
  if (i >= 5)
    return (
      fracture(...hit, i - 5) +
      (i === 5 ? plasma(point(muzzles[1][1]), hit, i, 9) : '')
    );
  const p = point(muzzles[1][+code[1] - 2]);
  if (i < 3) return shortCircuit(p, i, i === 1 ? 0.55 : 1.08);
  const dest = i === 3 ? [324, 141] : hit;
  return (
    plasma(p, dest, i, i === 3 ? 12 : 20) +
    arcFlash(...dest, i, i === 3 ? 0.55 : 0.98)
  );
}
// Two sharp forward edges and a black negative space echo the split blade.
function fangs(p, to, i) {
  return (
    halo(...p, 13) +
    along(p, to, (d) =>
      repeat(2, (j) =>
        scaleGroup(
          1,
          j ? -1 : 1,
          shape(
            `M-8 0L4 -10L${d * 0.4} -16L${d * 0.22} -29L${d} 0Z`,
            '#8d1637',
          ) +
            shape(
              `M0 0L12 -7L${d * 0.55} -11L${d * 0.3} -24L${d} 0Z`,
              '#ff512e',
            ) +
            shape(`M0 0L${d * 0.5} -7L${d * 0.37} -15L${d} 0Z`, '#ffdf37') +
            stroke(`M0 0L${d * 0.64} -5L${d} 0`, '#fff', 2),
        ),
      ),
    ) +
    arcFlash(...to, i, 0.53)
  );
}
// Thrust sparks keep their forward momentum. Rising cuts leave two
// diagonal tears. The dive discharges sideways at ground contact.
function discharge(x, y, t, attack) {
  const rising = attack === 'rising',
    dive = attack === 'dive';
  return group(
    x,
    y,
    rising ? -66 : 0,
    alpha(
      t === 1 ? 0.9 : 0.49,
      repeat(dive ? 8 : 6, (j) => {
        const sign = j % 2 ? 1 : -1;
        const u = ((j % 3) + 1) * t * 11,
          v = ((j * 11) % 25) * sign;
        const line = voltage(
          'M0 0L25 -10L18 -1L49 -11L40 -3L63 -7',
          j % 2 ? 2.1 : 1.6,
        );
        if (dive)
          return group(sign * u, -j * 4, 0, scaleGroup(sign * 0.73, 0.9, line));
        return group(
          u,
          v,
          sign * (6 + 3 * j),
          scaleGroup(rising ? 0.7 : 1, 0.8, line),
        );
      }),
    ),
  );
}
function garuruSword(i, code, point) {
  if (!i || i === 7) return '';
  if (i >= 5) return discharge(353, 148, i - 4, 'stab');
  const tip = swordTip(1, i, code, point);
  const hilt = point(
    { s1: [658, 171], s2: [1361, 225], b0: [365, 211], s3: [354, 758] }[code],
  );
  const light = along(
    hilt,
    tip,
    (d) =>
      shape(`M0 0L${d * 0.4} -4L${d} 0L${d * 0.4} 4Z`, '#fff875') +
      stroke('M0 0H' + d, 'white', 1.6),
  );
  if (i === 1) return light;
  if (i === 2)
    return (
      light +
      shortCircuit([(tip[0] + hilt[0]) / 2, (tip[1] + hilt[1]) / 2], i, 0.68)
    );
  return light + fangs(tip, [i === 3 ? 321 : 353, 148], i);
}
function alter(row, i, point) {
  if (i < 1 || i > 6) return '';
  if (row === 7) {
    if (i === 1) return shortCircuit(point(muzzles[1][0]), i, 0.71);
    if (i === 2)
      return (
        plasma(point(muzzles[1][1]), [339, 149], i, 11) +
        arcFlash(339, 149, 1, 0.62)
      );
    if (i === 3) return fracture(339, 149, 1, 0.63);
    if (i === 4) return shortCircuit(point([1424, 204]), i, 0.63);
    if (i === 5) return fangs(point([505, 763]), [339, 148], i);
    return discharge(339, 148, 1, 'stab');
  }
  if (row === 9) {
    if (i === 1) return shortCircuit(point([355, 441]), i, 0.39);
    if (i >= 5) return discharge(229, 150, i - 4, 'rising');
    const p = i === 2 ? point([976, 164]) : point([1320, 10]);
    // A climbing zigzag tears upward from the low guard to the current tip.
    return along([i === 2 ? 163 : 209, 223], p, (d) =>
      scaleGroup(
        d / 210,
        1,
        shape(
          'M0 0L78 18L56 8L156 27L132 6L210 0L121 -11L131 2L47 -12Z',
          '#9d1338',
        ) +
          shape(
            'M0 0L82 13L64 5L160 20L141 5L210 0L112 -6L124 4L68 -6Z',
            '#ff4533',
          ) +
          shape('M0 0L116 8L101 2L171 9L210 0L84 0Z', '#ffed4c') +
          voltage('M0 0L60 28L56 17L128 40L109 21L175 31L165 17L210 0', 3) +
          stroke('M0 0L130 5L125 1L210 0', 'white', 3),
      ),
    );
  }
  const hit = [406, 194];
  if (i === 1) return shortCircuit(point([446, 618]), i, 0.4);
  if (i === 2) return shortCircuit(point([971, 843]), i, 0.77);
  if (i <= 4)
    return (
      plasma(
        point(i === 3 ? [971, 843] : [1474, 772]),
        hit,
        i,
        i === 3 ? 13 : 19,
      ) + fracture(...hit, 0, 0.91)
    );
  return discharge(...hit, i - 4, 'dive');
}

// The two projections share a firing origin transform with their muzzle FX.
function echoes(i) {
  const a = [0, 141, 175, 187, 187, 184, 156][i];
  return [
    [a, 10],
    [a - 3, 144],
  ];
}
// Merciful Mode. Cool, translucent ribbons and feathers follow through
// after the blade has stopped. Frost grows radially in place before fading.
function pinlight(x, y, r) {
  return group(
    x,
    y,
    0,
    scaleGroup(
      r,
      r,
      halo(0, 0, 23) +
        shape('M-32 0Q-2 -1 0 -18Q2 -2 32 0Q2 1 0 18Q-2 2 -32 0Z', '#fff'),
    ),
  );
}
function fallingFeathers(x, y, t, n) {
  return repeat(n, (j) => {
    const side = j % 2 ? 1 : -1;
    const u = x + side * (((j * 17) % 45) + t * (6 + (j % 7)));
    const v = y + ((j * 31) % 96) - 49 + t * (6 + (j % 4));
    return group(
      u,
      v,
      side * (22 * j + t * 13),
      scaleGroup(
        0.62 + (j % 3) * 0.23,
        0.62 + (j % 3) * 0.23,
        shape(
          'M-15 5Q-6 -9 16 -7Q11 0 5 2L7 -1L2 3L-5 4L-1 1L-9 5Z',
          'url(#pearl)',
        ) + stroke('M-17 6Q-5 1 11 -5', '#fff', 1.2),
      ),
    );
  });
}
function frost(x, y, scale, t) {
  return group(
    x,
    y,
    t * 7,
    scaleGroup(
      scale,
      scale,
      halo(0, 0, 61) +
        repeat(6, (j) =>
          group(
            0,
            0,
            j * 60,
            shape(
              'M0 -62L5 -43L1 -22L16 -31L5 -13L0 -3L-5 -13L-16 -31L-1 -22L-5 -43Z',
              'url(#pearl)',
            ) +
              stroke(
                'M0 -58V0M-15 -44L0 -30L15 -44M-10 -51L0 -41L10 -51M-16 -27L0 -16L16 -27',
                '#d5fdff',
                2.2,
              ) +
              stroke('M-11 -59L0 -48L11 -59', '#97bcff', 1.5) +
              shape('M0 -69L4 -63L0 -59L-4 -63Z', 'white'),
          ),
        ) +
        shape('M0 -23L15 0L0 23L-15 0Z', '#fff') +
        shape('M0 -17L10 0L0 17L-10 0Z', '#7bcafa') +
        pinlight(0, 0, 0.63),
    ),
  );
}
function silk(p, q, t, thin = false) {
  return along(p, q, (d) => {
    const bend = (t === 4 ? -1 : 1) * (thin ? 12 : 26);
    const core = 'M0 0H' + d;
    return (
      alpha(0.22, stroke(core, '#7dc5ff', thin ? 8 : 19)) +
      repeat(2, (j) => {
        const b = j ? bend : -bend;
        const path = `M0 0C${d * 0.28} ${b} ${d * 0.64} ${-b * 1.6} ${d} 0`;
        return alpha(
          0.86,
          shape(
            path + `C${d * 0.57} ${-b * 0.8} ${d * 0.34} ${b * 0.55} 0 0Z`,
            'url(#pearl)',
          ) + stroke(path, j ? '#e5bbff' : '#90fff4', thin ? 1 : 1.5),
        );
      }) +
      stroke(core, '#82eaff', thin ? 4 : 8) +
      stroke(core, 'white', thin ? 2 : 4) +
      repeat(thin ? 2 : 6, (j) =>
        star(
          d * ((j * 0.173 + t * 0.11) % 1),
          Math.sin(j * 103 + t) * 9,
          3 + (j % 4),
        ),
      )
    );
  });
}
function wingSeal([x, y], i) {
  const power = i === 4 ? 0.54 : i === 5 ? 0.88 : 1;
  return group(
    x,
    y,
    0,
    scaleGroup(
      power,
      power,
      halo(0, 0, 65) +
        repeat(2, (j) =>
          scaleGroup(
            j ? 1 : -1,
            1,
            repeat(5, (n) =>
              group(
                3,
                4 + n * 3,
                -14 + n * 16,
                scaleGroup(
                  1 - n * 0.105,
                  1,
                  shape('M0 0Q32 -25 66 -42Q55 -12 13 2L0 10Z', 'url(#pearl)') +
                    stroke('M5 3Q44 -14 61 -35', '#fff', 1.5),
                ),
              ),
            ),
          ),
        ) +
        shape('M0 -43L13 0L0 50L-13 0Z', '#589afa') +
        shape('M0 -37L10 0L0 43L-10 0Z', '#c7ffff') +
        pinlight(0, 0, 1.13),
    ),
  );
}
function mercifulCannon(i, code, point, triple) {
  if (!i) return '';
  const target = triple ? [445, 125] : [442, 85];
  if (i === 7)
    return alpha(
      0.44,
      (triple ? wingSeal(target, i) : frost(...target, 1.08, 3)) +
        fallingFeathers(target[0], target[1], 2, 7),
    );
  if (i === 6) return triple ? wingSeal(target, i) : frost(...target, 0.98, 2);
  const p = point(muzzles[2][+code[1] - 2]);
  const [mx, my] = i < 3 ? [95, 41] : i === 5 ? [93, 27] : [95, 35];
  const sources = triple
    ? [p, ...echoes(i).map(([x, y]) => [x + mx, y + my])]
    : [p];
  return (
    sources
      .map((s, j) => {
        if (i < 3)
          return frost(...s, (j ? 0.23 : 0.38) * (i === 1 ? 0.67 : 1), i);
        const end =
          i === 3
            ? [
                s[0] + (target[0] - s[0]) * (j ? 0.52 : 0.7),
                s[1] + (target[1] - s[1]) * (j ? 0.52 : 0.7),
              ]
            : target;
        return (
          silk(s, end, i, j > 0) +
          pinlight(...s, 0.58) +
          (i === 3 ? pinlight(...end, 0.55) : '')
        );
      })
      .join('') +
    (triple && i >= 4
      ? wingSeal(target, i)
      : i === 5
        ? frost(...target, 0.75, 1)
        : i === 4
          ? frost(...target, 0.38, 0)
          : '')
  );
}
function moonCut(i, code, point) {
  if (!i) return '';
  if (i >= 6)
    return alpha(i === 6 ? 0.72 : 0.33, fallingFeathers(262, 112, i - 3, 9));
  const [x, y] = swordTip(2, i, code, point);
  if (i < 3) return pinlight(x, y, i === 1 ? 0.52 : 0.86);
  const reach = i === 3 ? 113 : i === 4 ? 157 : 182;
  const fall = i === 3 ? 42 : i === 4 ? 78 : 58;
  return (
    group(
      x,
      y,
      0,
      alpha(
        i === 5 ? 0.62 : 1,
        scaleGroup(
          reach / 150,
          fall / 74,
          shape(
            'M-64 -74Q101 2 0 0Q-41 -2 -76 -24C-18 3 93 6 -64 -74',
            'url(#pearl)',
          ) +
            shape('M-10 0Q112 2 150 -53Q131 -4 -10 0', 'url(#pearl)') +
            stroke(
              'M-61 -71C81 0 37 38 -66 -22M0 0Q86 3 150 -53',
              'white',
              2.5,
            ) +
            stroke('M11 8Q114 8 131 -25', '#98ccff', 1.6),
        ),
      ),
    ) +
    pinlight(x, y, 0.74) +
    fallingFeathers(278, 109, i - 2, 8)
  );
}
function mercy(row, i, code, point) {
  if (!i) return '';
  if (row === 7) return mercifulCannon(i, code, point, true);
  if (row === 9) {
    const center =
      i === 7
        ? [111, 120]
        : point(
            [
              [0, 0],
              [289, 207],
              [770, 158],
              [1292, 162],
              [805, 190],
              [1292, 162],
              [770, 158],
            ][i],
          );
    return (
      (i === 7 ? '' : pinlight(...center, i === 1 ? 0.58 : 1.13)) +
      (i >= 2
        ? alpha(
            i === 7 ? 0.27 : 0.86,
            fallingFeathers(125, 98, i - 1, 17) +
              repeat(21, (j) =>
                star(
                  23 + ((j * 91) % 222),
                  36 + ((j * 77 + i * 8) % 171),
                  2 + (j % 4),
                  '#fff',
                ),
              ),
          )
        : '')
    );
  }
  if (i === 1) return pinlight(...point([920, 104]), 0.4);
  if (i <= 3)
    return (
      beamPath(
        'M' +
          point([354, 594]).join(' ') +
          ' Q' +
          point([324, 534]).join(' ') +
          ' ' +
          point([257, 501]).join(' '),
        '#cfbaff',
        4,
      ) + star(...point([258, 503]), 5)
    );
  if (i === 7) return alpha(0.41, fallingFeathers(279, 115, 4, 7));
  const cut = group(
    278,
    128,
    -8,
    shape('M0 -117Q5 -42 12 -9L3 13L0 112L-5 22L-13 -12Z', 'url(#pearl)') +
      stroke('M0 -116V111', '#fff', i === 4 ? 3 : 1.6) +
      repeat(2, (j) =>
        scaleGroup(
          j ? -1 : 1,
          1,
          shape(
            'M1 -3Q39 -41 68 -80Q65 -55 33 -30L60 -46Q48 -24 25 -15L47 -21Q33 -3 1 2Z',
            'url(#pearl)',
          ),
        ),
      ),
  );
  return (
    alpha(i === 4 ? 1 : i === 5 ? 0.78 : 0.32, cut) +
    (i === 4 ? pinlight(278, 128, 1.22) : fallingFeathers(276, 116, i - 4, 11))
  );
}

function definitions(c) {
  return `<defs>
 <radialGradient id="shine"><stop stop-color="white"/><stop offset=".3" stop-color="${c}" stop-opacity=".86"/><stop offset="1" stop-color="${c}" stop-opacity="0"/></radialGradient>
 <radialGradient id="smoke"><stop stop-color="#fff"/><stop offset="1" stop-color="#e0f5ff" stop-opacity="0"/></radialGradient><radialGradient id="heat"><stop stop-color="#ffffcb"/><stop offset=".42" stop-color="#ffc12c"/><stop offset=".81" stop-color="#ff492a"/><stop offset="1" stop-color="#e62237" stop-opacity="0"/></radialGradient>
 <linearGradient id="forge" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#ffce29"/><stop offset=".37" stop-color="#ff4b16"/><stop offset=".81" stop-color="#d42222"/><stop offset="1" stop-color="#ffcd21"/></linearGradient>
 <linearGradient id="pearl" x1="0" y1="0" x2=".95" y2=".6"><stop stop-color="#73eaff"/><stop offset=".28" stop-color="#fdffff"/><stop offset=".55" stop-color="#a0ffff"/><stop offset=".8" stop-color="#d9bdff"/><stop offset="1" stop-color="#fff"/></linearGradient>
 </defs>`;
}
function combatEffects(k, row, i, code, point) {
  const color =
    k === 1 ? '#ff462a' : k === 0 && row !== 2 ? '#ffb62e' : '#4adfff';
  let body;

  if (row === 1)
    body =
      k === 0
        ? greySword(i, code, point)
        : k === 1
          ? garuruSword(i, code, point)
          : moonCut(i, code, point);
  else if (row === 2)
    body =
      k === 0
        ? iceRound(i, code, point)
        : k === 1
          ? greyCannon(i, code, point)
          : mercifulCannon(i, code, point, false);
  else if (k === 0)
    body = row === 10 ? missiles(i, point) : shield(i, point, row === 9);
  else body = k === 1 ? alter(row, i, point) : mercy(row, i, code, point);
  return svg(528, 256, definitions(color) + body);
}
async function underlay(k, row, i, input, point, x, y) {
  if (!battles[k][row] || !i || i === 7) return [];
  const layers = [];
  const c = ['#ffb13f', '#ff5836', '#72faff'][k];
  let back = '';
  if (k === 2 && row === 7) {
    // Smaller spectral doubles occupy separate depths above and below the beam.
    const ghost = await sharp(input)
      .resize(97)
      .tint('#5fcaff')
      .ensureAlpha()
      .linear(
        [1, 1, 1, [0, 0.22, 0.55, 0.82, 0.82, 0.55, 0.18][i]],
        [0, 0, 0, 0],
      )
      .png()
      .toBuffer();
    for (const [left, top] of echoes(i))
      layers.push({ input: ghost, left, top });
  }
  if (k === 2 && row === 9) {
    const r = [0, 30, 64, 94, 99, 97, 72][i];
    back += group(
      115,
      123,
      0,
      halo(0, 0, r * 1.12) +
        ring(0, 0, r, r, '#9beaff', 2) +
        ring(0, 0, r - 6, r - 6, 'white') +
        repeat(28, (j) =>
          group(
            0,
            0,
            (j * 360) / 28 + i * 12,
            shape(
              `M-1 ${r - 11}L0 ${r + 10}L2 ${r - 11}Z`,
              j % 2 ? c : 'white',
            ),
          ),
        ),
    );
  }

  if (i >= 2 && i <= 5) {
    if (k === 0 && row === 9)
      back += alpha(
        0.73,
        repeat(9, (j) =>
          group(
            Math.max(4, x - 30) + j * 4,
            83 + ((j * 53) % 122),
            0,
            shape('M0 0L89 -2 137 2Z', j % 2 ? c : 'white'),
          ),
        ),
      );
    if (k === 1 && [1, 9, 10].includes(row)) {
      const angle = row === 9 ? -31 : row === 10 ? 20 : 0;
      back += alpha(
        0.76,
        repeat(4, (j) =>
          group(
            Math.max(12, x - 12) + j * 5,
            81 + j * 27,
            angle,
            scaleGroup(
              0.6 + ((i * 3 + j * 5) % 7) / 11,
              1,
              shape(
                'M0 0L35 -9L23 0L75 -11L61 -4L108 -6L63 3L78 -6L26 7L31 -3Z',
                '#df1841',
              ) + voltage('M0 0L35 -9L23 0L75 -11L61 -4L108 -6', 2),
            ),
          ),
        ),
      );
    }
    if (k === 2 && [1, 10].includes(row))
      back += alpha(
        0.79,
        repeat(4, (j) =>
          group(
            8 + j * 11,
            45 + 17 * j,
            12 + j * 2,
            shape('M0 0Q84 26 137 13Q95 43 0 0Z', 'url(#pearl)'),
          ),
        ),
      );
  }

  const land =
    (row === 1 && [3, 4, 5].includes(i)) ||
    (row === 9 && [1, 6].includes(i)) ||
    (row === 10 && k === 1 && i === 6);
  if (k === 0 && land) {
    const r = i === 6 ? 102 : 76;
    back += alpha(
      0.74,
      group(
        115,
        242,
        0,
        ring(0, 0, r, 8, '#fbead2', 1.5) +
          repeat(12, (j) =>
            group(
              (j % 2 ? -1 : 1) * (32 + 5 * j),
              -((j * 19) % 16),
              0,
              shape('M-11 -8L13 1 -1 3Z', j % 3 ? '#ffecc9' : c),
            ),
          ),
      ),
    );
  }
  if (k === 1 && land)
    back += alpha(
      0.8,
      voltage('M12 242L49 233L35 241L94 227L150 244L137 236L213 246', 2),
    );
  if (back) layers.push({ input: svg(528, 256, definitions(c) + back) });
  return layers;
}

async function reflect(input, k, r, i, point, x, y, code) {
  if (!battles[k][r] || i < 1 || i > 5) return input;
  const c = k === 1 ? '#ff663d' : k === 2 || r === 2 ? '#68eaff' : '#ffac39';
  const [w, h] = await sharp(input)
    .metadata()
    .then((m) => [m.width, m.height]);
  const target =
    code[0] === 'g'
      ? point(muzzles[k][+code[1] - 2])
      : k === 2 && r === 9
        ? [x + w * 0.52, y + h * 0.33]
        : [x + w * 0.84, y + h * 0.48];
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
            `<path d="${mask}" fill="#1c192c"/>` + stroke(slash, '#b0b7d4', 6),
          ),
        );
        im = sharp(
          await im
            .composite([{ input: closed }])
            .png()
            .toBuffer(),
        );
      }
      const input = await im
        .resize(Math.round(pose.info.width * z))
        .png()
        .toBuffer();
      const lit = await reflect(input, k, r, i, point, x, y, code);
      const layers = await underlay(k, r, i, input, point, x, y);
      const frame = await empty(528, 256)
        .composite([
          ...layers,
          { input: lit, left: x, top: y },
          { input: effects(k, r, i, code, point) },
        ])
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
