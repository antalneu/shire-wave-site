// Wave theory on the CPU: spectra, dispersion, and the wave components that drive the solver.
export const G = 9.81, B = 1 / 15, FT = 3.28084, KN = 0.514444, MI = 1609.344;

// Exact linear (Airy) wavenumber, Newton iteration from the Eckart estimate
export function kAiry(w, h) {
  const m = w * w * h / G; let k = m / Math.sqrt(Math.tanh(m)) / h;
  for (let i = 0; i < 20; i++) { const t = Math.tanh(k * h); k -= (G * k * t - w * w) / (G * t + G * k * h * (1 - t * t)); }
  return k;
}
// Madsen-Sorensen Boussinesq dispersion: w^2 = g k^2 h (1 + B k^2h^2) / (1 + (B + 1/3) k^2h^2)
export function wBous(k, h) { const q = (k * h) ** 2; return Math.sqrt(G * k * k * h * (1 + B * q) / (1 + (B + 1 / 3) * q)); }
export function kBous(w, h) { let k = kAiry(w, h); for (let i = 0; i < 30; i++) { const e = 1e-4 * k, f = wBous(k, h) - w; k -= f * e / (wBous(k + e, h) - wBous(k, h)); } return k; }

// Fetch-limited growth, JONSWAP (Hasselmann et al. 1973), capped at the fully developed sea
// With a depth h the height is reduced to the energy the TMA spectrum allows there (Bouws et al. 1985).
export function seaFromWind(U, F, h = 0) {
  const X = Math.max(G * F / (U * U), 1), Tp = U / G / Math.max(3.5 * X ** -0.33, 0.13), wp = 2 * Math.PI / Tp; let Hs = Math.min(0.0016 * Math.sqrt(X), 0.243) * U * U / G;
  if (h) { let a = 0, b = 0; for (let w = .3 * wp; w < 8 * wp; w += wp / 200) { const e = jonswap(w, wp); a += e; b += e * tma(w, h); } Hs *= Math.sqrt(b / a); } return { Hs, Tp };
}
// JONSWAP shape in angular frequency; scale is fixed later from Hs
export function jonswap(w, wp, gamma = 3.3) {
  const s = w <= wp ? .07 : .09, r = Math.exp(-((w - wp) ** 2) / (2 * s * s * wp * wp));
  return w ** -5 * Math.exp(-1.25 * (wp / w) ** 4) * gamma ** r;
}
// TMA finite-depth factor (Kitaigorodskii)
export function tma(w, h) { const q = w * Math.sqrt(h / G); return q <= 1 ? q * q / 2 : q < 2 ? 1 - (2 - q) ** 2 / 2 : 1; }
// Mitsuyasu directional spreading exponent, U is wind speed
export function spreadS(w, wp, U) { const sp = Math.min(75, Math.max(3, 11.5 * (wp * U / G) ** -2.5)); return w <= wp ? sp * (w / wp) ** 5 : sp * (w / wp) ** -2.5; }

export function rng(seed) { return () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

/** Sea state as free waves on a wavenumber lattice (periods Lx, Ly), so it repeats seamlessly and needs no side walls.
 *  opts: Hs, Tp, U (wind m/s), dir (radians, 0 = straight at the beach), h depth, kmax. Returns comps and an energy report. */
export function makeSea({ Hs, Tp, U, dir, h, Lx, Ly, kmax, max = 128 }) {
  const wp = 2 * Math.PI / Tp, dkx = 2 * Math.PI / Lx, dky = 2 * Math.PI / Ly, all = []; let m0 = 0, m0all = 0;
  // energy above the solver's resolution, for the honest report
  for (let w = .3 * wp; w < 8 * wp; w += wp / 200) { const e = jonswap(w, wp) * tma(w, h); m0all += e; if (wBous(kmax, h) > w) m0 += e; }
  const nx = Math.ceil(kmax / dkx), ny = Math.ceil(kmax / dky);
  for (let i = 0; i <= nx; i++) for (let j = -ny; j <= ny; j++) {
    const kx = i * dkx, ky = j * dky, k = Math.hypot(kx, ky); if (k < 1e-6 || k > kmax) continue;
    const w = wBous(k, h), cg = (wBous(k * 1.001, h) - w) / (k * .001); let th = Math.atan2(ky, kx) - dir; th = Math.atan2(Math.sin(th), Math.cos(th));
    const D = Math.max(Math.cos(th / 2), 0) ** (2 * spreadS(w, wp, U)); if (kx <= 0) continue;
    const s = spreadS(w, wp, U), norm = Math.sqrt(s + .6) / (2 * Math.sqrt(Math.PI)); // normalisation of cos^2s, <2% for s>1
    // average over the lattice cell in frequency, or a narrow peak could fall between lattice points
    let S = 0; for (let q = -2; q <= 2; q++) { const wq = Math.max(.05, w + q / 5 * cg * dkx); S += jonswap(wq, wp) * tma(wq, h) / 5; }
    const e = S * D * norm * cg / k * dkx * dky, r = rng(i * 7919 + (j + 512) * 104729 + 17); all.push({ kx, ky, k, w, e, ph: r() * 2 * Math.PI });
  }
  // (kx, ky) and (kx, -ky) have the same frequency and would leave a fixed pattern along the shore that no averaging removes: keep one of each pair, carrying the energy of both
  const pair = new Map(); for (const q of all) { const id = q.kx + "," + Math.abs(q.ky); (pair.get(id) || pair.set(id, []).get(id)).push(q); } all.length = 0;
  // the side is chosen so the running sideways energy stays as close as possible to that of the full sea: the mean direction is kept
  const sum = p => p.reduce((t, q) => t + q.e, 0), side = q => q.e * q.ky / q.k; let off = 0; for (const p of [...pair.values()].sort((a, b) => sum(b) - sum(a))) { const e = sum(p), want = p.reduce((t, q) => t + side(q), 0) + off, q = p.reduce((a, b) => Math.abs(want - e * a.ky / a.k) <= Math.abs(want - e * b.ky / b.k) ? a : b); off = want - e * q.ky / q.k; all.push({ ...q, e }); }
  all.sort((a, b) => b.e - a.e); const c = all.slice(0, max); let E = 0; for (const q of c) E += q.e;
  const target = (Hs / 4) ** 2 * (m0 / m0all); for (const q of c) q.a = Math.sqrt(2 * q.e * target / E);
  return { comps: c, resolved: m0 / m0all, kept: E / all.reduce((s, q) => s + q.e, 0) };
}
