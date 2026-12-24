// The coast, shared by the physics, the pictures and the side view.
export const LX = 128, LY = 96, H0 = 3.6;
/** Size of the wave engine's cells. 0.25 m on a graphics card; weaker chips get a coarser grid (see start-up in app.js). Set before anything is built. */
export let DX, NX, NY, NREL;
export function setGrid(dx) { NX = Math.round(LX / dx); NY = Math.round(LY / dx); DX = LX / NX; NREL = Math.round(20 / DX); }
setGrid(.25);
export const REEF_H = .8364, SIDE = 1.2192;
/** One SHIRE piece on its own, and how much each further piece adds: they nest a little, as in the Rhino tower */
export const PIECE = .2320, PITCH = .1985;
/** Height of a reef. u.n: number of single pieces in the stack; without it the reef is the whole Rhino tower. */
export const heightOf = u => u.n ? PIECE + (u.n - 1) * PITCH : REEF_H;
const ss = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
/** Bed level (m above mean sea level): 12 ft of water, a 1:20 slope, a 1:12 beach face with gentle cusps, a flat berm. Must match bed() in shaders.js */
export function bedAt(x, y) {
  const b = Math.min(2.4, x < 20 ? -H0 : x < 80 ? -H0 + .05 * (x - 20) : -.6 + (x - 80) / 12);
  return b + .10 * ss(60, 84, x) * (1 - ss(100, 114, x)) * (Math.sin(2 * Math.PI * y * 3 / LY) + .6 * Math.sin(2 * Math.PI * y * 5 / LY + 1.3));
}
export function bedGrid() { const b = new Float32Array(NX * NY); for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) b[j * NX + i] = bedAt(i * DX, j * DX - LY / 2); return b; }
/** Resistance of the reef, fitted so one row matches van Gent et al. (2023), hollow perforated type C. See tests: reef. */
export const CD = 8;
/** A denser reef that does not exist yet: resistance chosen so one and two rows come close to van Gent's formula for rock (type B) in 4.3 ft of water */
export const CD_DENSE = 30;
// Calls hit(cell, fraction covered, reef) for every cell a reef touches (rotated squares, 5x5 samples per cell)
function footprints(units, hit) {
  const r = SIDE * .7072 + DX;
  for (const u of units) { const cs = Math.cos(u.a), sn = Math.sin(u.a); for (let j = Math.floor((u.y - r + LY / 2) / DX); j <= Math.ceil((u.y + r + LY / 2) / DX); j++) for (let i = Math.max(0, Math.floor((u.x - r) / DX)); i <= Math.min(NX - 1, Math.ceil((u.x + r) / DX)); i++) {
    let n = 0; for (let a = 0; a < 25; a++) { const px = i * DX + ((a % 5) / 5 - .4) * DX - u.x, py = j * DX - LY / 2 + (Math.floor(a / 5) / 5 - .4) * DX - u.y; if (Math.abs(px * cs + py * sn) < SIDE / 2 && Math.abs(py * cs - px * sn) < SIDE / 2) n++; }
    if (n) hit(((j % NY) + NY) % NY * NX + i, n / 25, u); } }
}
/** Fraction of each cell covered by reefs */
export function coverGrid(units) { const c = new Float32Array(NX * NY); footprints(units, (k, f) => { c[k] = Math.min(1, c[k] + f); }); return c; }
/** Height of the reef in each cell, for layouts with stacks; null when every reef is the tower */
export function heightGrid(units) {
  if (!units.some(u => u.n)) return null; const h = new Float32Array(NX * NY), c = new Float32Array(NX * NY);
  footprints(units, (k, f, u) => { h[k] += f * heightOf(u); c[k] += f; }); return h.map((v, k) => c[k] ? v / c[k] : 0);
}
// Column-major 4x4 matrices
export const mul = (a, b) => { const o = new Float32Array(16); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) { let s = 0; for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k]; o[c * 4 + r] = s; } return o; };
export const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], norm = a => { const l = Math.hypot(...a); return a.map(v => v / l); };
export function view(eye, f, up) { const z = norm(f.map(v => -v)), x = norm(cross(up, z)), y = cross(z, x); return new Float32Array([x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, -dot(x, eye), -dot(y, eye), -dot(z, eye), 1]); }
export const persp = (fov, asp, n) => { const f = 1 / Math.tan(fov / 2); return new Float32Array([f / asp, 0, 0, 0, 0, f, 0, 0, 0, 0, 0, -1, 0, 0, n, 0]); }; // reversed depth, no far plane
export const ortho = (w, h, n, f) => new Float32Array([2 / w, 0, 0, 0, 0, 2 / h, 0, 0, 0, 0, 1 / (f - n), 0, 0, 0, f / (f - n), 1]); // reversed depth
export function invert(m) { const a = [...m], o = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]; for (let c = 0; c < 4; c++) { let p = c; for (let r = c; r < 4; r++) if (Math.abs(a[c * 4 + r]) > Math.abs(a[c * 4 + p])) p = r; for (let k = 0; k < 4; k++) { [a[k * 4 + c], a[k * 4 + p]] = [a[k * 4 + p], a[k * 4 + c]]; [o[k * 4 + c], o[k * 4 + p]] = [o[k * 4 + p], o[k * 4 + c]]; } const d = 1 / a[c * 4 + c]; for (let k = 0; k < 4; k++) { a[k * 4 + c] *= d; o[k * 4 + c] *= d; } for (let r = 0; r < 4; r++) if (r !== c) { const f = a[c * 4 + r]; for (let k = 0; k < 4; k++) { a[k * 4 + r] -= f * a[k * 4 + c]; o[k * 4 + r] -= f * o[k * 4 + c]; } } } return new Float32Array(o); }
export const xform = (m, p) => { const o = [0, 0, 0, 0]; for (let r = 0; r < 4; r++) o[r] = m[r] * p[0] + m[4 + r] * p[1] + m[8 + r] * p[2] + m[12 + r] * (p[3] ?? 1); return o; };
