import { Solver, getDevice } from "./solver.js"; import { Renderer, CLARITY } from "./render.js"; import { Section } from "./section.js";
import * as S from "./scene.js"; import { G, FT, KN, MI, makeSea, seaFromWind, wBous } from "./waves.js";
const $ = q => document.querySelector(q), $$ = q => [...document.querySelectorAll(q)], clamp = (v, a, b) => Math.max(a, Math.min(b, v)), RAD = Math.PI / 180, still = matchMedia("(prefers-reduced-motion:reduce)");
const say = t => $("#msg").textContent = t, fail = t => { $("#load").classList.remove("off"); say(t); };
const P = { mode: "wind", wind: 18, fetch: 25, hs: 3, tp: 5, dir: 10, tide: 0, sun: 42, clarity: 0 }, HMAX = 2.0;
let dev, sim, ren, cut, units = [], sel = 0, many = [], view = "sea", sectionY = 0;
// ---- shared links: #l=<layout> or #r=<x,y,degrees,stack;...>, and #w=<the water settings> ------------------------
const PK = ["wind", "fetch", "hs", "tp", "dir", "tide", "sun"], link = new URLSearchParams(location.hash.slice(1));
{ const w = (link.get("w") || "").split(",").map(Number); if (w.length === PK.length + 2 && w.every(Number.isFinite)) { PK.forEach((k, i) => { const e = $("#" + k); P[k] = clamp(w[i], +e.min, +e.max); }); P.mode = w[7] ? "direct" : "wind"; P.clarity = clamp(Math.round(w[8]), 0, 2); } }
const U = (x, y, a = 0, n) => ({ x, y, a, n, z: S.bedAt(x, y) - .02 }); // n: stack of n single pieces; without it, the whole Rhino tower
// rows that follow one curve, bulging towards the open sea, every other row shifted half a reef to cover the joints. xs: where each row crosses the middle; R: radius of the first row; half: half its length
const curve = (xs, R, half) => xs.flatMap((x, r) => { const q = R - x + xs[0], o = [], n = Math.floor(half / 1.25) + 1; for (let i = -n; i <= n; i++) { const s = (i + r % 2 / 2) * 1.25, t = s / q; if (Math.abs(s) <= half + .01) o.push(U(xs[0] + R - q * Math.cos(t), q * Math.sin(t), -t)); } return o; });
const layouts = {
  rows3: () => curve([65, 67.2, 69.4], 30, 15.6), rows8: () => curve([64, 65.25, 67.6, 68.85, 71.2, 72.45, 74.8, 76.05], 60, 15.6), // eight rows in four pairs, with calmer water between the pairs
  cascade: () => [7, 6, 5, 4, 3, 2].flatMap((n, r) => Array.from({ length: 25 }, (_, i) => U(64 + r * 1.25, (i - 12) * 1.25, 0, n))), // steps down towards the beach
  one:() => [U(66, 0)], row: () => Array.from({ length: 9 }, (_, i) => U(66, (i - 4) * 1.5)),
  arc: () => { const o = []; for (const [x, off] of [[65, 0], [67.2, 1.1]]) for (let i = -5; i <= 5; i++) { const y = i * 2.2 + off; if (y < 12.5) o.push(U(x + .022 * y * y, y, (i * 37 % 90) * RAD)); } return o; },
  stagger: () => { const o = []; for (let r = 0; r < 3; r++) for (let i = -4; i <= 4; i++) o.push(U(64 + r * 2.1, i * 2.7 + (r % 2 ? 1.35 : 0))); return o; },
  groups: () => { const o = []; for (const c of [-8.5, 0, 8.5]) for (let r = 0; r < 2; r++) for (let i = -1; i <= 1; i++) o.push(U(65 + r * 2, c + i * 1.7 + r * .85 - .4)); return o; } };
// ---- sea state -------------------------------------------------------------------------------------------------
const waves = new Map(); let seaNow;
function setSea(first) {
  const tide = P.tide / FT, wind = P.wind * KN; let q = P.mode === "wind" ? seaFromWind(wind, P.fetch * MI, S.H0 + tide) : { Hs: P.hs / FT, Tp: P.tp }; const raw = q.Hs; q = { Hs: Math.min(q.Hs, HMAX), Tp: clamp(q.Tp, 1.5, 12) };
  const h = S.H0 + tide, m = makeSea({ ...q, U: Math.max(wind, 3), dir: -P.dir * RAD, h, Lx: S.LX, Ly: S.LY, kmax: 3 / S.H0, max: 128 }); seaNow = { ...q, raw, resolved: m.resolved };
  for (const c of waves.values()) c.goal = 0; for (const c of m.comps) { const id = c.kx.toFixed(4) + "," + c.ky.toFixed(4), old = waves.get(id); if (old) old.goal = c.a; else waves.set(id, { ...c, a: first ? c.a : 0, goal: c.a }); }
  for (const c of waves.values()) c.w = wBous(Math.hypot(c.kx, c.ky), h); ren?.setWind(wind, -P.dir * RAD);
  let t = `Waves ${(raw * FT).toFixed(1)} ft high reach this coast, one about every ${q.Tp.toFixed(1)} seconds.`; if (raw > HMAX) t += ` Water this shallow (${(h * FT).toFixed(0)} ft) cannot carry them, so the simulation starts at ${(HMAX * FT).toFixed(1)} ft.`; if (m.resolved < .9) t += ` ${Math.round(100 * (1 - m.resolved))}% of their energy is in short chop the simulator only draws.`; $("#seaText").textContent = t; if (!first) restart();
}
function ease(dt) { const k = 1 - Math.exp(-dt / 1.6); for (const [id, c] of waves) { c.a += (c.goal - c.a) * k; if (!c.goal && c.a < 1e-4) waves.delete(id); } let l = [...waves.values()]; if (l.length > 250) l = l.sort((a, b) => b.a - a.a).slice(0, 250); sim.setComps(l); }
// ---- reefs -----------------------------------------------------------------------------------------------------
let simT = 0, since = 0; const SETTLE = 14;
function restart() { since = 0; sim && (sim.stat = 0); }
function changed() { for (const u of units) u.z = S.bedAt(u.x, u.y) - .02; sim.setCover(S.coverGrid(units), S.heightGrid(units)); ren.units = units; if (sel >= 0 && units[sel]) sectionY = units[sel].y; cut.held = false; tools(); restart(); }
const clash = (i, x, y, a = 0) => units.some((u, j) => j !== i && overlap(u, { x, y, a }));
// squares that turn: separating-axis test
function overlap(p, q) { const r = S.SIDE / 2 * .995, dx = q.x - p.x, dy = q.y - p.y; for (const a of [p.a, q.a]) for (const t of [a, a + Math.PI / 2]) { const c = Math.cos(t), s = Math.sin(t), e = v => r * (Math.abs(Math.cos(v.a - t)) + Math.abs(Math.sin(v.a - t))); if (Math.abs(dx * c + dy * s) >= e(p) + e(q)) return false; } return true; }
// several reefs selected at once (many): they move and turn as one block and keep their distances. sel stays the reef that is measured.
const pick = l => { many = l.length > 1 ? l : []; if (l.length && !l.includes(units[sel])) sel = units.indexOf(l[0]); tools(); };
function tools() { const n = many.length, all = n === units.length, set = (q, t) => { if ($(q).textContent !== t) $(q).textContent = t; }; $("#all").disabled = units.length < 2; $("#turn").disabled = $("#del").disabled = !units[sel]; set("#all", n ? "Deselect" : "Select all"); set("#del", n ? `Remove ${n}` : "Remove"); if (n) { $("#hint").hidden = false; set("#hint", `Drag the frame or a handle to move ${all ? "all " : ""}${n} reefs.`); } else set("#hint", "Drag a reef, or the dashed line."); }
const apart = pos => many.length === units.length || !units.some(u => !many.includes(u) && pos.some(p => overlap(u, p)));
const fence = (pos, dx, dy) => { const f = (k, d, lo, hi) => { const v = pos.map(p => p[k]); return clamp(d, lo - Math.min(...v), hi - Math.max(...v)); }; return [f("x", dx, 24, 92), f("y", dy, -38, 38)]; };
const place = pos => { many.forEach((u, i) => Object.assign(u, pos[i])); mark(); changed(); };
/** Moves the selected block by dx, dy from the positions in from. Slides along reefs that are not selected. at: how far it already is. */
function shift(from, dx, dy, at = [0, 0]) { const [x, y] = fence(from, dx, dy); for (const d of [[x, y], [x, at[1]], [at[0], y]]) { if (d[0] === at[0] && d[1] === at[1]) continue; const pos = from.map(p => ({ x: p.x + d[0], y: p.y + d[1], a: p.a })); if (apart(pos)) { place(pos); return d; } } return at; }
const spots = () => many.map(({ x, y, a }) => ({ x, y, a })), centre = () => { const x = many.map(u => u.x), y = many.map(u => u.y); return [(Math.min(...x) + Math.max(...x)) / 2, (Math.min(...y) + Math.max(...y)) / 2]; };
function turnAll() { const [cx, cy] = centre(), from = spots(); for (let k = 1; k < 24; k++) { const t = k * 15 * RAD, c = Math.cos(t), s = Math.sin(t), p = from.map(u => ({ x: cx + (u.x - cx) * c - (u.y - cy) * s, y: cy + (u.x - cx) * s + (u.y - cy) * c, a: (u.a + t) % (Math.PI / 2) })), [dx, dy] = fence(p, 0, 0), pos = p.map(u => ({ ...u, x: u.x + dx, y: u.y + dy })); if (apart(pos)) return place(pos); } }
const inside = (x, y) => [clamp(x, 24, 92), clamp(y, -38, 38)];
// next free spot beside the selected reef, first along the shore, then in rows in front and behind; lined up with that reef's own angle
function add() {
  if (units.length >= 200) return; const b = units[sel] || units[units.length - 1] || { x: 66, y: -1.25, a: 0 }, c = Math.cos(b.a), n = Math.sin(b.a);
  for (const row of [0, 1, -1, 2, -2, 3, -3, 4]) for (let r = row ? 0 : 1; r < 30; r++) for (const s of r ? [1, -1] : [1]) { const p = row * 1.25, q = s * r * 1.25, x = b.x + p * c - q * n, y = b.y + p * n + q * c; if (Math.abs(y) < 38 && x > 24 && x < 92 && !clash(-1, x, y, b.a)) { units.push(U(x, y, b.a, b.n)); sel = units.length - 1; many = []; mark(); changed(); return; } }
}
let dense = false;
function setDense(on) { dense = on; sim.cd = on ? S.CD_DENSE : S.CD; $$("[data-k]").forEach(b => b.setAttribute("aria-pressed", (b.dataset.k === "dense") === on)); $("#kNote").hidden = !on; restart(); }
function turn() { if (many.length) return turnAll(); const u = units[sel]; if (!u) return; for (let k = 1; k <= 6; k++) { const a = (u.a + k * 15 * RAD) % (Math.PI / 2); if (!clash(sel, u.x, u.y, a)) { u.a = a; return changed(); } } }
function del() { if (!units[sel]) return; if (many.length) { units = units.filter(u => !many.includes(u)); many = []; } else units.splice(sel, 1); sel = Math.min(sel, units.length - 1); mark(); changed(); }
const middle = () => units.reduce((b, u, i) => Math.abs(u.y) + .02 * u.x < Math.abs(units[b].y) + .02 * units[b].x ? i : b, 0);
let named = "one"; const mark = l => { named = l; $$("[data-l]").forEach(b => b.setAttribute("aria-pressed", b.dataset.l === l)); };
for (const b of $$(".grid [data-l]")) b.insertAdjacentHTML("afterbegin", `<svg viewBox="58 -17 24 34" aria-hidden="true">${layouts[b.dataset.l]().map(u => `<circle cx="${(b.dataset.l === "one" ? 70 : u.x).toFixed(1)}" cy="${u.y.toFixed(1)}" r="${b.dataset.l === "one" ? 1.7 : .62}"/>`).join("")}</svg>`);
const choose = l => { units = layouts[l](); many = []; sel = middle(); mark(l); changed(); Object.assign(cams.sea, structuredClone(units.length > 1 && innerWidth > innerHeight ? far : home.sea)); };
// ---- camera ----------------------------------------------------------------------------------------------------
const cams = { sea: { t: [69, -.3, 0], yaw: 32, pitch: 15, d: 11.5, fov: 46 }, map: { t: [69, -.4, 0], yaw: -90, pitch: 89.9, d: 150, fov: 13 }, under: { t: [66, -.8, 0], yaw: 40, pitch: 6, d: 3.4, fov: 52 } }, home = {}, far = { t: [70, -.3, 0], yaw: 30, pitch: 13, d: 15, fov: 44 }; if (innerWidth < innerHeight) Object.assign(cams.sea, { t: [66.2, -.4, .6], pitch: 19, d: 13 }); Object.assign(home, structuredClone(cams)); let cur = structuredClone(cams.sea);
function go(v) { view = v; document.body.dataset.view = v; $$("[data-v]").forEach(b => b.setAttribute("aria-pressed", b.dataset.v === v)); const u = units[sel] || units[0]; if (u && v === "under") { cams.under = structuredClone(home.under); cams.under.t = [u.x, u.z + .46, u.y]; cur = structuredClone(cams.under); } else if (cur.pitch < 12 && v !== "under" || still.matches) cur = structuredClone(cams[v]); }
function eyeOf(c) { const y = c.yaw * RAD, p = c.pitch * RAD, f = [Math.cos(p) * Math.cos(y), -Math.sin(p), Math.cos(p) * Math.sin(y)]; return { f, eye: c.t.map((v, i) => v - f[i] * c.d), up: [Math.sin(p) * Math.cos(y), Math.cos(p), Math.sin(p) * Math.sin(y)] }; }
function camera(dt) {
  const c = cams[view], k = 1 - Math.exp(-dt * 5); for (const q of ["pitch", "fov"]) cur[q] += (c[q] - cur[q]) * k; cur.yaw += ((((c.yaw - cur.yaw) % 360) + 540) % 360 - 180) * k; cur.d *= (c.d / cur.d) ** k; for (let i = 0; i < 3; i++) cur.t[i] += (c.t[i] - cur.t[i]) * k;
  const o = eyeOf(cur), tide = sim.tide; if (view === "under") { const lo = S.bedAt(o.eye[0], o.eye[2]) + .16, hi = tide - .32; o.eye[1] = Math.max(lo, Math.min(hi, o.eye[1])); const f = S.norm(S.sub(cur.t, o.eye)); o.f = f; o.up = [0, 1, 0]; } else o.eye[1] = Math.max(o.eye[1], Math.max(tide + 1.9, S.bedAt(clamp(o.eye[0], 0, 125), o.eye[2]) + 1.6));
  return { ...o, fov: cur.fov * RAD, focus: cur.t, dist: view === "map" ? 34 : cur.d };
}
// ---- pointer and keys ------------------------------------------------------------------------------------------
const over = $("#over"); let drag = null; const touch = new Map();
function ground(e, h) { const r = over.getBoundingClientRect(), x = (e.clientX - r.left) / r.width * 2 - 1, y = 1 - (e.clientY - r.top) / r.height * 2, a = S.xform(ren.ivp, [x, y, 1]), b = S.xform(ren.ivp, [x, y, .001]), p = a.slice(0, 3).map(v => v / a[3]), q = b.slice(0, 3).map(v => v / b[3]), t = (h - p[1]) / (q[1] - p[1]); return [p[0] + (q[0] - p[0]) * t, p[2] + (q[2] - p[2]) * t]; }
const near = e => { let b = -1, m = S.SIDE * .8; units.forEach((u, i) => { const g = ground(e, u.z + S.heightOf(u) * .8), d = Math.hypot(g[0] - u.x, g[1] - u.y); if (d < m) { m = d; b = i; } }); return b; };
// The frame around a selected block. Its side handle moves the block to and from the beach, its top handle along the shore, and the rest of it any way. The handles stay in the part of the picture that is free. grip: which way the part under the pointer moves the block.
const px = (x, y, z) => { const p = S.xform(ren.vp, [x, z, y]); return [(p[0] / p[3] * .5 + .5) * over.clientWidth, (.5 - p[1] / p[3] * .5) * over.clientHeight]; };
const box = (u, m) => { const c = Math.cos(u.a), s = Math.sin(u.a), r = S.SIDE / 2 + m, z = u.z + S.heightOf(u); return [[-r, -r], [r, -r], [r, r], [-r, r]].map(([a, b]) => px(u.x + a * c - b * s, u.y + a * s + b * c, z)); };
function gizmo() {
  if (many.length < 2 || !ren?.vp) return null; const q = many.flatMap(u => box(u, 0)), x = q.map(p => p[0]), y = q.map(p => p[1]), x0 = Math.min(...x) - 12, x1 = Math.max(...x) + 12, y0 = Math.min(...y) - 12, y1 = Math.max(...y) + 12, w = over.clientWidth, h = over.clientHeight, end = h - 84, xm = clamp((Math.max(x0, 0) + Math.min(x1, w)) / 2, 30, w - 30), r = over.getBoundingClientRect(), top = Math.max(12, ...[$("#hint"), $(".act")].map(e => e.getBoundingClientRect()).filter(q => q.left - r.left < xm + 27 && q.right - r.left > xm - 27).map(q => q.bottom - r.top + 16)), ys = clamp(y0, top, end), xs = clamp(x1, 16, w - 16);
  return { z: many.reduce((s, u) => s + u.z + S.heightOf(u), 0) / many.length, x0, x1: xs, y0: ys, y1, side: [xs, clamp((ys + Math.min(y1, end)) / 2, top + 30, end)], top: [xm, ys] };
}
function grip(e) { const c = gizmo(); if (!c) return null; const r = over.getBoundingClientRect(), t = e.pointerType === "touch" ? 17 : 8, on = ([x, y], a, b) => Math.abs(e.clientX - r.left - x) < a + t && Math.abs(e.clientY - r.top - y) < b + t; return on(c.side, 5, 17) ? [1, 0] : on(c.top, 17, 5) ? [0, 1] : null; }
const within = e => { const c = gizmo(), r = over.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top; return !!c && x > c.x0 && x < c.x1 && y > c.y0 && y < c.y1; };
const grab = (e, way, hit) => { const z = gizmo().z; return { way, hit, z, g: ground(e, z), from: spots(), at: [0, 0], px: e.clientX, py: e.clientY }; };
over.addEventListener("pointerdown", e => {
  over.setPointerCapture(e.pointerId); touch.set(e.pointerId, e); if (touch.size === 2) { const [a, b] = [...touch.values()]; drag = { pinch: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), d: cams[view].d }; return; } const c = cams[view];
  if (view === "map") { const add = e.shiftKey || e.ctrlKey, way = add ? null : grip(e); if (way) { drag = grab(e, way); return; } const i = near(e), u = units[i]; if (u && add) { const l = many.length ? many : units[sel] ? [units[sel]] : []; pick(l.includes(u) ? l.filter(q => q !== u) : [...l, u]); return; } if (many.includes(u)) { drag = grab(e, [1, 1], i); return; }
    if (i >= 0) { many = []; tools(); sel = i; const g = ground(e, units[i].z + .7); drag = { reef: i, dx: units[i].x - g[0], dy: units[i].y - g[1] }; sectionY = units[i].y; cut.held = false; tools(); return; } if (within(e)) { drag = grab(e, [1, 1]); return; } const g = ground(e, 0); if (Math.abs(g[1] - sectionY) < .02 * cur.d * .22) { drag = { line: true }; return; } drag = { pan: g, t: [...c.t], px: e.clientX, py: e.clientY }; return; }
  drag = { x: e.clientX, y: e.clientY, yaw: c.yaw, pitch: c.pitch };
});
over.addEventListener("pointermove", e => {
  if (touch.has(e.pointerId)) touch.set(e.pointerId, e); const c = cams[view]; if (!drag) { const way = view === "map" && grip(e); if (way) over.style.cursor = way[0] ? "ew-resize" : "ns-resize"; else if (view === "map" && ren?.ivp) over.style.cursor = near(e) >= 0 ? "grab" : within(e) ? "move" : Math.abs(ground(e, 0)[1] - sectionY) < .3 ? "ns-resize" : "default"; else over.style.cursor = ""; return; }
  if (drag.pinch) { if (touch.size < 2) return; const [a, b] = [...touch.values()]; zoom(drag.d * drag.pinch / Math.max(20, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY))); return; }
  if (drag.px !== undefined && Math.hypot(e.clientX - drag.px, e.clientY - drag.py) > 4) drag.moved = true;
  if (drag.way) { if (!drag.moved) return; const g = ground(e, drag.z); drag.at = shift(drag.from, (g[0] - drag.g[0]) * drag.way[0], (g[1] - drag.g[1]) * drag.way[1], drag.at); return; }
  if (drag.reef !== undefined) { const u = units[drag.reef], g = ground(e, u.z + .7), [x, y] = inside(g[0] + drag.dx, g[1] + drag.dy); if (!clash(drag.reef, x, y, u.a)) { u.x = x; u.y = y; } else if (!clash(drag.reef, x, u.y, u.a)) u.x = x; else if (!clash(drag.reef, u.x, y, u.a)) u.y = y; $("#hint").hidden = true; mark(); changed(); return; }
  if (drag.line) { sectionY = clamp(ground(e, 0)[1], -40, 40); return; }
  if (drag.pan) { const g = ground(e, 0); c.t[0] = clamp(c.t[0] + (drag.pan[0] - g[0]) * .5, 30, 100); c.t[2] = clamp(c.t[2] + (drag.pan[1] - g[1]) * .5, -34, 34); cur.t[0] = c.t[0]; cur.t[2] = c.t[2]; return; }
  c.yaw = drag.yaw + (e.clientX - drag.x) * .22; c.pitch = clamp(drag.pitch + (e.clientY - drag.y) * .18, view === "under" ? -14 : 6, view === "under" ? 30 : 80);
});
for (const k of ["pointerup", "pointercancel"]) over.addEventListener(k, e => { touch.delete(e.pointerId); const d = drag; drag = null; if (k === "pointerup" && d && !d.moved && many.length) { if (d.pan) pick([]); else if (d.hit >= 0) { sel = d.hit; many = []; changed(); } } });
const zoom = d => { const c = cams[view], r = { sea: [5, 60], map: [40, 330], under: [1.7, 7] }[view]; c.d = clamp(d, ...r); }; over.addEventListener("wheel", e => { e.preventDefault(); zoom(cams[view].d * Math.exp(e.deltaY * .0012)); }, { passive: false });
over.addEventListener("keydown", e => {
  const u = units[sel], k = e.key; let ok = true; if (k === "]" || k === "[") { if (units.length) { many = []; sel = (sel + (k === "]" ? 1 : -1) + units.length) % units.length; changed(); } }
  else if (view === "map" && (e.ctrlKey || e.metaKey) && k.toLowerCase() === "a") pick([...units]); else if (k === "Escape" && many.length) pick([]);
  else if (view === "map" && many.length && k.startsWith("Arrow")) { const d = e.shiftKey ? 1 : .1; shift(spots(), k === "ArrowRight" ? d : k === "ArrowLeft" ? -d : 0, k === "ArrowDown" ? d : k === "ArrowUp" ? -d : 0); }
  else if (many.length && view !== "map" && /^(r|delete|backspace)$/i.test(k)) ok = false;
  else if (view === "map" && u && k.startsWith("Arrow")) { const d = e.shiftKey ? 1 : .1, [x, y] = inside(u.x + (k === "ArrowRight" ? d : k === "ArrowLeft" ? -d : 0), u.y + (k === "ArrowDown" ? d : k === "ArrowUp" ? -d : 0)); if (!clash(sel, x, y, u.a)) { u.x = x; u.y = y; mark(); changed(); } }
  else if (k.startsWith("Arrow")) { const c = cams[view]; if (k === "ArrowLeft") c.yaw -= 6; if (k === "ArrowRight") c.yaw += 6; if (k === "ArrowUp") c.pitch = clamp(c.pitch + 4, 6, 80); if (k === "ArrowDown") c.pitch = clamp(c.pitch - 4, view === "under" ? -14 : 6, 80); }
  else if (k.toLowerCase() === "r") turn(); else if (k === "Delete" || k === "Backspace") del(); else if (k === "+" || k === "=") zoom(cams[view].d * .85); else if (k === "-") zoom(cams[view].d / .85); else ok = false; if (ok) e.preventDefault();
});
// ---- controls --------------------------------------------------------------------------------------------------
const show = { wind: v => v + " knots", fetch: v => v + " miles", hs: v => v.toFixed(1) + " ft", tp: v => v.toFixed(1) + " s", dir: v => v ? Math.abs(v) + (v > 0 ? "° up the map" : "° down the map") : "Straight at the beach", tide: v => (v > 0 ? "+" : "") + v.toFixed(1) + " ft", sun: v => v + "°" }; let sunT;
const fill = e => e.style.setProperty("--p", (e.value - e.min) / (e.max - e.min) * 100 + "%");
for (const k in show) { const e = $("#" + k), o = $(`output[for=${k}]`); e.value = P[k]; o.textContent = show[k](P[k]); fill(e); e.oninput = () => { P[k] = +e.value; fill(e); o.textContent = show[k](P[k]); if (k === "sun") { cancelAnimationFrame(sunT); sunT = requestAnimationFrame(() => ren.setSun(P.sun, ren.sunAz)); } else setSea(); }; }
const put = (k, v) => { P[k] = v; const e = $("#" + k); e.value = v; fill(e); $(`output[for=${k}]`).textContent = show[k](v); }, tell = () => { $("#panel").dataset.m = P.mode; $$("button[data-m]").forEach(b => b.setAttribute("aria-pressed", b.dataset.m === P.mode)); $$("[data-w]").forEach(b => b.setAttribute("aria-pressed", P.mode === "wind" && +b.dataset.w === P.wind)); }; tell(); $("#wind").addEventListener("input", tell);
$$("button[data-m]").forEach(b => b.onclick = () => { if (P.mode === b.dataset.m) return; if (b.dataset.m === "direct") { put("hs", +clamp(seaNow.Hs * FT, .3, 6.5).toFixed(1)); put("tp", +clamp(seaNow.Tp, 2.5, 10).toFixed(1)); } P.mode = b.dataset.m; tell(); setSea(); });
$$("[data-w]").forEach(b => b.onclick = () => { P.mode = "wind"; put("wind", +b.dataset.w); tell(); setSea(); });
const clear = () => $$("[data-c]").forEach(b => b.setAttribute("aria-pressed", +b.dataset.c === P.clarity)); clear(); $$("[data-c]").forEach(b => b.onclick = () => { ren.clarity = P.clarity = +b.dataset.c; clear(); });
$("#moreB").onclick = () => { const o = $("#more").hidden; $("#more").hidden = !o; $("#moreB").setAttribute("aria-expanded", o); $("#moreB").textContent = o ? "Fewer settings" : "More settings"; if (o) $("#moreB").scrollIntoView({ block: "start", behavior: still.matches ? "auto" : "smooth" }); };
let shareT; $("#share").onclick = async () => {
  const q = new URLSearchParams(); if (named) q.set("l", named); else q.set("r", units.map(u => [u.x.toFixed(2), u.y.toFixed(2), Math.round(u.a / RAD), ...(u.n ? [u.n] : [])].join(",")).join(";")); q.set("w", [...PK.map(k => P[k]), +(P.mode === "direct"), P.clarity].join(",")); if (dense) q.set("k", 1);
  history.replaceState(null, "", "#" + decodeURIComponent(q.toString())); let t = "Link copied"; try { await navigator.clipboard.writeText(location.href); } catch { t = "Link is in the address bar"; } $("#share").textContent = t; clearTimeout(shareT); shareT = setTimeout(() => $("#share").textContent = "Share", 2600);
};
$$("[data-v]").forEach(b => b.onclick = () => go(b.dataset.v)); $("#add").onclick = () => { if (view === "under") go("map"); add(); }; $("#all").onclick = () => pick(many.length ? [] : [...units]); $("#turn").onclick = turn; $("#del").onclick = del; $("#how").onclick = () => { $("#about").showModal(); $("#about").scrollTop = 0; };
$$("[data-k]").forEach(b => b.onclick = () => { if ((b.dataset.k === "dense") !== dense) setDense(!dense); });
$$("[data-l]").forEach(b => b.onclick = () => choose(b.dataset.l));
// ---- film: the live sea waits while it is open, so the graphics card has only one job ---------------------------
const film = $("#film"), video = $("#film video"), parts = $$("[data-f]"), sharp = innerWidth > 900 && Math.max(screen.width, screen.height) * devicePixelRatio > 2000 ? "-4k" : "";
const playFilm = b => { const f = "assets/film/" + b.dataset.f; parts.forEach(p => p.setAttribute("aria-pressed", p === b)); video.poster = f + ".jpg"; video.src = f + sharp + ".mp4"; video.setAttribute("aria-label", `A cut-out block of sea. Layout: ${b.firstChild.data.toLowerCase()}. Waves rise, break over the reefs and calm down behind them.`); if (!still.matches) video.play().catch(() => {}); };
$("#try").onclick = () => $("[data-l=rows8]").click();
$("#play").onclick = () => { film.showModal(); if (!video.src) playFilm(parts[0]); else if (!still.matches) video.play().catch(() => {}); }; film.addEventListener("close", () => video.pause());
parts.forEach(b => b.onclick = () => playFilm(b));
// ---- readings: significant wave height = 4 x standard deviation of the surface, from the running statistics ---------------------------------
let busy = false, rows = null, rowBusy = false;
async function measure() {
  if (busy || !units.length) { if (!units.length) text(null); return; } busy = true; const n = S.NX * S.NY, stamp = since; try { const m = await sim.read(sim.M); if (stamp > since) return; const u = units[sel] || units[0], group = units.filter(q => Math.abs(q.y - u.y) < .6 + .7072 * S.SIDE), xb = Math.max(...group.map(q => q.x)) + .6;
    const box = (l, x0, x1, y0, y1) => { let e = 0, c = 0; for (let j = Math.round((y0 + S.LY / 2) / S.DX); j <= (y1 + S.LY / 2) / S.DX; j++) for (let i = Math.round(x0 / S.DX); i <= x1 / S.DX; i++) { const k = ((j + S.NY) % S.NY) * S.NX + i; if (sim.tide - sim.Z[2 * k] < .3) continue; const q = 2 * (l * n + k), v = m[q + 1] - m[q] * m[q]; e += Math.max(v, 0); c++; } return c ? 4 * Math.sqrt(e / c) : NaN; };
    const ys = units.map(q => q.y), ya = Math.min(...ys), yb = Math.max(...ys), xr = Math.max(...units.map(q => q.x)), mid = (ya + yb) / 2, half = Math.min(Math.max(13, (yb - ya) / 2 + 5), S.LY / 2 - S.DX); text({ w: 2 * half * FT, b: box(0, xb + .5, xb + 3.5, u.y - .6, u.y + .6), b0: box(1, xb + .5, xb + 3.5, u.y - .6, u.y + .6), s: box(0, xr + 2, xr + 7, mid - half, mid + half), s0: box(1, xr + 2, xr + 7, mid - half, mid + half) });
  } finally { busy = false; }
}
const pct = (a, b) => { const v = Math.round(100 * (1 - a / b)); return Math.abs(v) < 2 ? ["Under 2%", "change"] : [Math.abs(v) + "%", v > 0 ? "lower" : "higher"]; };
function text(m) {
  const set = (id, v) => { const e = $(id); if (e.textContent !== v) e.textContent = v; }, all = (p, w, ab, t) => { set("#mP", p); set("#mW", w); set("#mAB", ab); set("#mT", t); }, f = v => (v * FT).toFixed(1) + " ft"; $("#try").hidden = true;
  if (!m) return all("–", "No reefs yet", "Add one to see what it does.", ""); const kind = dense ? "Denser reef. " : ""; if (since < SETTLE + 6) return all("–", "Letting the sea adjust", `Readings start in ${Math.ceil(SETTLE + 6 - since)} s`, kind);
  const t = since - SETTLE, wide = isFinite(m.s) && isFinite(m.s0) ? pct(m.s, m.s0).join(" ") + ` across ${Math.round(m.w)} ft of coast. ` : "", age = `${t < 60 ? "Early estimate" : "Estimate"}, ${t < 120 ? Math.floor(t) + "\u00a0s" : Math.floor(t / 60) + "\u00a0min"} of\u00a0waves`;
  if (!isFinite(m.b) || !isFinite(m.b0)) return all("–", "Too shallow to measure here", "Pick a reef in deeper water.", kind + wide); const [p, w] = pct(m.b, m.b0), weak = units.length === 1 && Math.abs(1 - m.b / m.b0) < .06;
  all(p.replace("Under ", "<"), w === "change" ? "change behind this reef" : w + " waves behind this reef", `${f(m.b0)} without, ${f(m.b)} with`, kind + (weak ? "" : wide) + age); $("#try").hidden = !weak;
}
async function line() { if (rowBusy) return; rowBusy = true; try { const j = ((Math.round((sectionY + S.LY / 2) / S.DX) % S.NY) + S.NY) % S.NY, o = j * S.NX * 16, b = S.NX * 16; rows = await Promise.all([sim.read(sim.S, b, o), sim.read(sim.S, b, o + S.NX * S.NY * 16)]); } finally { rowBusy = false; } }
// ---- map marks -------------------------------------------------------------------------------------------------
let drawn = false;
function marks() {
  const w = over.clientWidth, h = over.clientHeight, d = Math.min(devicePixelRatio || 1, 2), g = over.getContext("2d"); if (over.width !== Math.round(w * d) || over.height !== Math.round(h * d)) { over.width = Math.round(w * d); over.height = Math.round(h * d); } const on = view === "map" && cur.pitch >= 86; if (!on && !drawn) return; drawn = on; g.setTransform(d, 0, 0, d, 0, 0); g.clearRect(0, 0, w, h); if (!on) return;
  g.lineCap = "round"; const [, ly] = px(66, sectionY, 0); g.strokeStyle = "rgba(255,255,255,.95)"; g.lineWidth = 1.5; g.setLineDash([8, 7]); g.beginPath(); g.moveTo(0, ly); g.lineTo(w, ly); g.stroke(); g.setLineDash([]); g.font = "14px Archivo, sans-serif"; g.fillStyle = "#fff"; const sh = (t, x, y) => { g.lineWidth = 3; g.strokeStyle = "rgba(6,18,22,.55)"; g.strokeText(t, x, y); g.fillText(t, x, y); }; { const l = "Side view", lw = g.measureText(l).width; sh(l, w < 700 ? w - lw - 12 : 28, ly - 9); }
  if (many.length && many.length < units.length) { g.save(); g.fillStyle = "rgba(255,255,255,.4)"; g.beginPath(); for (const u of many) { const q = box(u, .02); g.moveTo(...q[0]); q.slice(1).forEach(p => g.lineTo(...p)); g.closePath(); } g.fill(); g.restore(); }
  const u = many.length ? null : units[sel]; if (u) { const q = box(u, .12); g.beginPath(); q.forEach(p => g.lineTo(...p)); g.closePath(); g.lineJoin = "round"; g.strokeStyle = "#fff"; g.lineWidth = 2.5; g.stroke(); const over_ = (sim.tide - u.z - S.heightOf(u)) * FT, t = (u.n ? `Stack of ${u.n}, ` : "") + (Math.abs(over_) < .05 ? "top level with the still water" : over_ >= 0 ? over_.toFixed(1) + " ft of water over the top" : (-over_).toFixed(1) + " ft above the water"), p = q.reduce((a, b) => b[0] + b[1] > a[0] + a[1] ? b : a); const tw = g.measureText(t).width, tx = Math.min(p[0] + 14, w - tw - 18), ty = w < 700 ? Math.min(...q.map(b => b[1])) - 16 : p[1] + 44 > h - 76 ? Math.min(...q.map(b => b[1])) - 14 : p[1] + 26; g.fillStyle = "rgba(6,18,22,.66)"; g.beginPath(); g.roundRect(tx - 8, ty - 16, tw + 16, 23, 5); g.fill(); g.fillStyle = "#fff"; g.fillText(t, tx, ty); }
  const k = gizmo(); if (k) { g.save(); g.shadowColor = "rgba(6,24,28,.5)"; g.shadowBlur = 4 * d; g.strokeStyle = "#fff"; g.lineWidth = 1.5; g.beginPath(); g.roundRect(k.x0, k.y0, k.x1 - k.x0, k.y1 - k.y0, 12); g.stroke(); for (const [[x, y], a, b, i] of [[k.side, 5, 17, 0], [k.top, 17, 5, 1]]) { g.fillStyle = drag?.way && drag.way[i] && !drag.way[1 - i] ? "#006d77" : "#fff"; g.beginPath(); g.roundRect(x - a, y - b, 2 * a, 2 * b, 5); g.fill(); } g.restore(); }
  { const x = w < 700 ? 40 : 62, y = h * (w < 700 ? .3 : .5), a = P.dir * RAD; g.save(); g.translate(x, Math.abs(y - ly) < 60 ? y + (y < ly ? -70 : 70) : y); sh("Waves", -20, 40); g.rotate(-a); for (const [c, l] of [["rgba(6,18,22,.5)", 5], ["#fff", 2.5]]) { g.strokeStyle = c; g.lineWidth = l; g.beginPath(); g.moveTo(-24, 0); g.lineTo(24, 0); g.moveTo(14, -8); g.lineTo(24, 0); g.lineTo(14, 8); g.stroke(); } g.restore(); }
  const L = Math.abs(px(76.096, 0, 0)[0] - px(66, 0, 0)[0]) * .6038, x = w - 24 - L, y = h - (w < 700 ? 88 : 26); g.fillStyle = "#fff"; g.fillRect(x, y, L, 2); g.fillRect(x, y - 5, 2, 12); g.fillRect(x + L - 2, y - 5, 2, 12); sh("20 ft", x + L / 2 - 14, y - 9);
}
// ---- main loop -------------------------------------------------------------------------------------------------
let last = 0, acc = 0, load = 0, seen = 0, lost = false, tick = 0;
export function step(real) { // real: seconds of real time to advance
  acc += real; const n = Math.min(8, Math.floor(acc / sim.dt)); acc = Math.min(acc - n * sim.dt, sim.dt); const dt = n * sim.dt, goal = P.tide / FT, dT = clamp(goal - sim.tide, -.12 * dt, .12 * dt); ease(dt); if (since < SETTLE) sim.stat = 0;
  const e = dev.createCommandEncoder(); if (n) { sim.encode(e, n, { dtide: dT, tstat: 600 }); sim.tide += dT; } since += dt; simT += dt; const cam = camera(real); ren.frame(e, cam, dt, sim.tide, sim.comps);
  const cross = units.filter(u => Math.abs(u.y - sectionY) < S.SIDE * .7);
  // the side view follows the selected reef, moved over just enough to show every row on the line when they fit
  if (units[sel] && !cut.held) { let to = units[sel].x + 1.2; const xs = cross.map(u => u.x), half = (cut.x1 - cut.x0) / 2, lo = Math.max(...xs) + 1 - half, hi = Math.min(...xs) - 1 + half; if (lo <= hi + .1) to = clamp(to, lo, hi); cut.cx += (to - cut.cx) * .1; }
  cut.y = sectionY; cut.fit(sim.tide, clamp(seaNow.Hs * .72, .45, 1.45), cross.length > 1 ? Math.max(...cross.map(u => u.x)) - Math.min(...cross.map(u => u.x)) + 2.1 : 0); ren.section(e, cut.reef, cross, cut.x0, cut.x1, cut.zl, cut.zt, sectionY); dev.queue.submit([e.finish()]);
  if (tick++ % 2 === 0) line(); if (tick % 30 === 0) measure(); cut.draw(rows, sim.tide, cross, view === "map" ? "Side view along the dashed line" : "Side view through the selected reef"); marks();
}
// Picture sharpness follows how long the graphics chip really works on a frame, not the screen's own refresh rate. GOAL: milliseconds per frame.
// At most two frames wait for the chip at a time: more would only make the picture lag behind the mouse.
const GOAL = 26; let waiting = 0, done = 0;
async function timed() {
  waiting++; const sent = performance.now(); await dev.queue.onSubmittedWorkDone(); waiting--; const now = performance.now(), ms = Math.min(now - Math.max(sent, done), 200); done = now; load = load ? load * .85 + ms * .15 : ms; if (++seen < 8) return;
  if (load > GOAL * 1.1 && ren.scale > .5) { ren.scale = Math.max(.5, ren.scale * Math.max(.75, Math.sqrt(GOAL / load))); load = seen = 0; } else if (load < GOAL * .6 && ren.scale < 1 && seen > 40) { ren.scale = Math.min(1, ren.scale * 1.15); load = seen = 0; }
}
// Coarser than a third of a metre fails the run-up test, so the list stops there. The finest grid this chip can run in real time with room left for the picture. The best of several short runs counts: a sleeping graphics card needs a moment to speed up.
const GRIDS = [.25, 1 / 3], dtOf = dx => .2 * dx / Math.sqrt(G * 4.6);
const build = () => new Solver(dev, { nx: S.NX, ny: S.NY, ns: 2, dx: S.DX, dt: dtOf(S.DX), bed: S.bedGrid(), nrel: S.NREL, cd: S.CD }).init();
async function fit() {
  const ask = +new URLSearchParams(location.search).get("grid"); if (ask >= .2 && ask <= .5) { S.setGrid(ask); return build(); }
  const s = await build(), room = .42, start = performance.now(); setSea(true); s.setComps([...waves.values()]); await s.run(8); let ms = 1e9; do { const t = performance.now(); await s.run(24); ms = Math.min(ms, (performance.now() - t) / 24); } while (ms / dtOf(.25) > room * 1000 && performance.now() - start < 1200);
  const dx = GRIDS.find(d => ms * (.25 / d) ** 2 / dtOf(d) <= room * 1000) || GRIDS[GRIDS.length - 1]; s.still(); s.n = s.t = 0; if (dx === GRIDS[0]) return s; s.destroy(); S.setGrid(dx); return build();
}
// Time is handed out evenly: after one slow frame the next ones catch up bit by bit, so the waves do not jerk
let even = 1 / 60, owed = 0;
function loop(t) { if (lost) return; if (waiting > 1 || film.open) return requestAnimationFrame(loop); const gap = (t - last) / 1000; last = t; if (gap > .5) { load = seen = owed = 0; even = Math.min(gap, .05); } even += (Math.min(gap, .1) - even) * .1; owed = Math.min(owed + gap, .2); const real = Math.max(0, even + (owed - even) * .2); owed -= real; if (real > 0) { step(real); timed(); } requestAnimationFrame(loop); }
(async () => {
  try {
    dev = await getDevice(); if (!dev) return fail("This browser cannot run the simulator. It needs WebGPU: use a recent Chrome or Edge on a computer with a graphics card."); dev.lost.then(i => { if (i.reason !== "destroyed") { lost = true; fail("The graphics card stopped responding. Reload the page to start again."); } }); window.gpuErrors = []; dev.addEventListener("uncapturederror", e => { if (gpuErrors.length < 10) gpuErrors.push(e.error.message.slice(0, 600)); console.error(e.error.message); });
    sim = await fit(); const slow = S.DX > .26; $("#hz").textContent = Math.round(1 / sim.dt); if (slow) { $("#gridT").textContent = " On this computer it uses cells of 1.1 ft instead of 0.8 ft so that it keeps up. Both sizes pass the same tests."; $("#about a").href += "?grid=0.333333"; } ren = new Renderer(dev, $("#sea"), sim); ren.sunEl = P.sun; if (slow) { ren.coarse = true; ren.scale = .65; } cut = new Section($(".stage")); setSea(true); ease(0); sim.rampT = 4; say("Loading your reef and letting waves reach the beach"); await Promise.all([ren.init(), (async () => { sim.live = 1; const all = Math.round(30 / sim.dt); for (let k = 0; k < all; k += 200) { await sim.run(Math.min(200, all - k)); say(`Letting waves reach the beach, ${Math.min(99, Math.round(100 * (k + 200) / all))}%`); } sim.twin(); })()]); setSea(true); ren.clarity = P.clarity; const own = (link.get("r") || "").split(";").slice(0, 200).map(q => q.split(",").map(Number)).filter(q => q.length >= 3 && q.every(Number.isFinite)).map(([x, y, a, n]) => U(...inside(x, y), a * RAD, n ? clamp(Math.round(n), 1, 7) : undefined)); if (link.get("k")) setDense(true); if (own.length) { units = own; sel = middle(); mark(); changed(); if (own.length > 1) Object.assign(cams.sea, structuredClone(far)); } else choose(Object.hasOwn(layouts, link.get("l")) ? link.get("l") : "one"); cur = structuredClone(cams.sea);
    sim.rampT = 0; since = SETTLE - 4; sim.stat = 0; await line(); $("#load").classList.add("off"); if (slow && /nvidia|amd/i.test(dev.adapterInfo?.vendor || "")) { $("#slowT").textContent = "Your graphics card is busy with something else, so the picture is less sharp."; $("#faster").hidden = true; } if (slow && !localStorage.getItem("slowSeen")) $("#slow").hidden = false; $("#faster").onclick = () => $("#speed").showModal(); $("#slowX").onclick = () => { $("#slow").hidden = true; localStorage.setItem("slowSeen", 1); }; $("#load").addEventListener("transitionend", () => $("#load").setAttribute("aria-hidden", true)); window.app = { step, go, cams, get cur() { return cur; }, get units() { return units; }, get many() { return many; }, get frame() { return gizmo(); }, sim, ren, cut, P, measure, get load() { return load; }, get slow() { return S.DX > .26; }, grid: S.DX, get since() { return since; }, set: choose, home }; last = performance.now(); requestAnimationFrame(loop);
  } catch (e) { console.error(e); fail("The simulator could not start: " + (e.message || e)); }
})();
