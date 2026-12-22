// Omegamon's mantle, Alter-S's separate streamers and Merciful Mode's wings.
// Project articulated surfaces in master coordinates before downsampling.
// The head, torso and weapons stay on the fixed plane throughout the gust.
const exposures = [
  [2600, 210, 175, 165, 110, 170, 200, 240],
  [2560, 195, 170, 165, 110, 165, 195, 230],
  [2620, 220, 195, 185, 110, 185, 215, 240],
];
const blinkFrame = 4;
const smooth = (a, b, x) => {
  const f = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return f * f * (3 - 2 * f);
};

// A travelling gust with delayed response at the trailing hem. A single
// gust is followed by a quiet hold. Angular velocity falls to zero at rest.
function gust(t, delay) {
  const phase = Math.max(0, Math.min(1, (t - delay) / (7.6 - delay * 0.5)));
  return Math.sin(Math.PI * phase) ** 2;
}
function mantle(x, y, t) {
  const free = smooth(280, 130, x) * smooth(400, 488, y);
  const corner = smooth(103, 32, x) * smooth(340, 467, y);
  const w =
    Math.max(free, corner) *
    smooth(270, 165, x) *
    smooth(566, 500, y) *
    smooth(0, 58, y - 0.55 * x - 331);
  const u = (221 - x) / 220;
  const sweep = gust(t, 1.1 * u);
  const ripple = gust(t + 0.8, 1.35 * u) - gust(t - 0.55, 1.35 * u);
  // The white outer fold rolls toward the viewer before the red lining.
  return [
    w * (-4 * sweep + 8 * ripple),
    w * (-33 * sweep + 7 * ripple),
    w * (28 * sweep + 12 * ripple) * Math.cos(0.036 * x + 0.012 * y),
  ];
}
function streamers(x, y, t) {
  // The upper hook flexes about its neck. The forked tails follow later.
  const hook =
    smooth(207, 110, y) * smooth(279, 209, x) * smooth(307, 257, x + y);
  const low =
    smooth(181, 264, y) * smooth(134, 71, x) * smooth(504, 480, x + y);
  const h = gust(t + 0.7, (0.7 * (220 - y)) / 200);
  const l = gust(t, (1.5 * (y - 180)) / 300);
  const angle = hook * h * 0.157;
  const tip = low * l;
  const dx = x - 135,
    dy = y - 199;
  return [
    dx * (Math.cos(angle) - 1) -
      dy * Math.sin(angle) +
      tip * (12 + 6 * Math.sin(y / 42)) -
      smooth(365, 456, y) *
        smooth(79, 47, x) *
        smooth(504, 478, x + y) *
        l *
        10,
    dx * Math.sin(angle) + dy * (Math.cos(angle) - 1) - 9 * hook * h - 22 * tip,
    26 * hook * h * Math.cos(0.018 * x) + 19 * tip * Math.sin(0.025 * y),
  ];
}
function wings(x, y, t) {
  // Shoulder joints stay pinned. Primaries open later than the coverts,
  // with less excursion on the foreshortened far side. Keep the two
  // weapons in front, including where the blade crosses the far wing.
  const far = x > 330;
  const reach = far ? x - 403 : 229 - x;
  const root = far ? 115 : 79;
  const ySpan = y - root;
  const joint = smooth(0, 109, reach);
  const feather = smooth(33, 332, ySpan);
  const avoid = far
    ? smooth(0, 53, x - y - 131) * smooth(469, 527, x)
    : smooth(0, 51, 149 - x) * smooth(0, 46, 409 - y + 1.38 * (87 - x)) +
      smooth(482, 555, y) * smooth(144, 95, x);
  const crown =
    smooth(119, 74, y) * smooth(far ? 395 : 250, far ? 465 : 168, x);
  const weight = Math.max(crown, joint * Math.min(1, avoid));
  const lift = 0.12 * weight * gust(t + 0.25, (far ? 0.3 : 0) + 1.14 * feather);
  const pitch = lift * (far ? 0.07 : 0.071);
  const sweep = lift * (far ? 0.19 : 0.26);
  const span = reach * Math.cos(pitch) + ySpan * Math.sin(pitch);
  const side = far ? 1 : -1;
  const depth = span * Math.sin(sweep);
  // The narrow lower primary is seen on the other side of the sword.
  const tail = far
    ? smooth(482, 510, x) *
      smooth(477, 507, y) *
      smooth(566, 525, x) *
      gust(t, 1.2)
    : 0;
  return [
    side * (span * Math.cos(sweep) - reach) +
      (far ? 0 : lift * (11 + 21 * feather)) -
      tail * 14,
    ySpan * (Math.cos(pitch) - 1) -
      reach * Math.sin(pitch) -
      lift * (12 + 4 * feather) +
      tail * 2,
    depth,
  ];
}

// Render each projected triangle at master resolution. The depth
// gradient modulates reflected light on folds, not the surrounding armour.
function renderIdle(master, k, frame) {
  const { data, info } = master;
  const { width, height } = info;
  if (width !== 1254 || height !== 1254 || info.channels !== 4)
    throw Error('Unexpected idle master dimensions');
  const rig = [mantle, streamers, wings][k];
  const pixels = Buffer.from(data);
  for (let i = 0; i < pixels.length; i += 4)
    if (!pixels[i + 3]) pixels.writeUInt32LE(0, i);
  if (!frame) return { data: pixels, info };
  function vertex(u, v) {
    const [dx, dy, z] = rig(u / 2, v / 2, frame);
    return { u, v, x: u + 2 * dx, y: v + 2 * dy, z: 2 * z };
  }
  function triangle(a, b, c) {
    if (
      a.x === a.u &&
      a.y === a.v &&
      b.x === b.u &&
      b.y === b.v &&
      c.x === c.u &&
      c.y === c.v
    )
      return;
    const bx = b.x - a.x,
      by = b.y - a.y,
      cx = c.x - a.x,
      cy = c.y - a.y;
    const det = bx * cy - by * cx;
    if (det <= 0) throw Error('Folded idle mesh ' + [k, frame, a.u, a.v]);
    const shade =
      1 +
      Math.max(
        -0.085,
        Math.min(0.085, (((b.z - a.z) * cy - (c.z - a.z) * by) / det) * 0.09),
      );
    const x0 = Math.max(0, Math.floor(Math.min(a.x, b.x, c.x))),
      x1 = Math.min(width, Math.ceil(Math.max(a.x, b.x, c.x)));
    const y0 = Math.max(0, Math.floor(Math.min(a.y, b.y, c.y))),
      y1 = Math.min(height, Math.ceil(Math.max(a.y, b.y, c.y)));
    for (let y = y0; y < y1; y++)
      for (let x = x0; x < x1; x++) {
        const dx = x + 0.5 - a.x,
          dy = y + 0.5 - a.y;
        const p = (dx * cy - dy * cx) / det,
          q = (dy * bx - dx * by) / det;
        if (p < -1e-8 || q < -1e-8 || p + q > 1.00000001) continue;
        const u = a.u + p * (b.u - a.u) + q * (c.u - a.u);
        const v = a.v + p * (b.v - a.v) + q * (c.v - a.v);
        const left = Math.floor(u),
          top = Math.floor(v),
          dst = (y * width + x) * 4;
        // Interpolate coverage and premultiplied colour, including off-canvas taps.
        let r = 0,
          g = 0,
          blue = 0,
          coverage = 0;
        for (let j = top; j <= top + 1; j++)
          for (let i = left; i <= left + 1; i++) {
            if (i < 0 || i >= width || j < 0 || j >= height) continue;
            const src = (j * width + i) * 4;
            const weight =
              data[src + 3] * (1 - Math.abs(u - i)) * (1 - Math.abs(v - j));
            coverage += weight;
            r += weight * data[src];
            g += weight * data[src + 1];
            blue += weight * data[src + 2];
          }
        if (coverage < 0.5) {
          pixels.writeUInt32LE(0, dst);
          continue;
        }
        pixels[dst] = Math.min(255, Math.round((r * shade) / coverage));
        pixels[dst + 1] = Math.min(255, Math.round((g * shade) / coverage));
        pixels[dst + 2] = Math.min(255, Math.round((blue * shade) / coverage));
        pixels[dst + 3] = Math.round(coverage);
      }
  }
  // Pad the mesh beyond the texture so the moving silhouette clears its
  // previous position, even when a contour sits against the canvas edge.
  const step = 12;
  let prev = [];
  for (let v = -96; v <= height + 108; v += step) {
    const row = [];
    for (let u = -96; u <= width + 108; u += step) {
      const a = vertex(u, v),
        j = row.length;
      if (prev.length && j) {
        triangle(prev[j - 1], prev[j], a);
        triangle(prev[j - 1], a, row[j - 1]);
      }
      row.push(a);
    }
    prev = row;
  }
  return { data: pixels, info };
}
module.exports = { renderIdle, exposures, blinkFrame };
