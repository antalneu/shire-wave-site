import { bedAt, DX, NX, REEF_H, SIDE } from "./scene.js";
const FT = 3.28084;
/** The side view: a true cut through the simulation. One metre is the same number of pixels sideways and up, so nothing is stretched. */
export class Section {
  constructor(stage) { this.stage = stage; [this.back, this.reef, this.front] = stage.querySelectorAll("canvas"); this.y = 0; this.cx = 66; this.w0 = this.w1 = null; let d; stage.addEventListener("pointerdown", e => { d = [e.clientX, this.cx]; stage.setPointerCapture(e.pointerId); }); stage.addEventListener("pointermove", e => { if (d) { this.cx = Math.max(24, Math.min(104, d[1] - (e.clientX - d[0]) / this.s)); this.held = true; } }); for (const k of ["pointerup", "pointercancel"]) stage.addEventListener(k, () => d = null); }
  /** Pixels per metre: fits from the deepest bed on show to above the highest crest */
  fit(tide, top, span = 0) { // span: metres that should fit across; the view zooms out by at most a quarter for it
    const w = this.stage.clientWidth, h = this.stage.clientHeight, d = Math.min(devicePixelRatio || 1, 2); this.W = w; this.H = h; this.d = d; for (const c of [this.back, this.reef, this.front]) { const a = Math.round(w * d), b = Math.round(h * d); if (c.width !== a || c.height !== b) { c.width = a; c.height = b; } }
    const zb = bedAt(this.cx, this.y), up = tide + top; let s = (h - (w < 560 ? 50 : 34)) / (up - zb + .5); s = Math.min(s, 150); if (span) s = Math.min(s, Math.max(.75 * s, w / span)); this.s = this.s ? this.s + (s - this.s) * .06 : s; const lo = zb - .5; this.zl = this.zl === undefined ? lo : this.zl + (lo - this.zl) * .06; this.x0 = this.cx - w / 2 / this.s; this.x1 = this.cx + w / 2 / this.s; this.zt = this.zl + h / this.s;
  }
  X(x) { return (x - this.x0) * this.s; } Z(z) { return this.H - (z - this.zl) * this.s; }
  draw(rows, tide, reefs, label) {
    const { W, H, d, s } = this, b = this.back.getContext("2d"), f = this.front.getContext("2d"); for (const g of [b, f]) { g.setTransform(d, 0, 0, d, 0, 0); g.clearRect(0, 0, W, H); }
    const at = (r, x) => { const i = Math.max(0, Math.min(NX - 2, x / DX)), k = Math.floor(i), t = i - k; return r[4 * k] * (1 - t) + r[4 * k + 4] * t; }, n = Math.ceil(W / 3), line = (g, r) => { for (let i = 0; i <= n; i++) { const x = this.x0 + (this.x1 - this.x0) * i / n, z = Math.max(at(r, x), bedAt(x, this.y)); g.lineTo(this.X(x), this.Z(z)); } };
    const bed = g => { g.beginPath(); g.moveTo(0, H); for (let i = 0; i <= n; i++) { const x = this.x0 + (this.x1 - this.x0) * i / n; g.lineTo(this.X(x), this.Z(bedAt(x, this.y))); } g.lineTo(W, H); g.closePath(); };
    if (rows) { b.beginPath(); b.moveTo(0, H); line(b, rows[0]); b.lineTo(W, H); b.closePath(); b.fillStyle = "#b5dfe3"; b.fill(); } bed(b); b.fillStyle = "#e9dfc9"; b.fill();
    if (rows) { f.save(); f.beginPath(); f.moveTo(0, 0); for (let i = 0; i <= n; i++) { const x = this.x0 + (this.x1 - this.x0) * i / n; f.lineTo(this.X(x), this.Z(bedAt(x, this.y))); } f.lineTo(W, 0); f.clip(); f.beginPath(); f.moveTo(0, H); line(f, rows[0]); f.lineTo(W, H); f.closePath(); f.fillStyle = "rgba(90,178,188,.24)"; f.fill(); f.restore();
      const seg = (r, st, lw, dash) => { f.setLineDash(dash); f.lineWidth = lw; f.strokeStyle = st; f.beginPath(); let on = false; for (let i = 0; i <= n; i++) { const x = this.x0 + (this.x1 - this.x0) * i / n, z = at(r, x), wet = z - bedAt(x, this.y) > .01; if (wet) on ? f.lineTo(this.X(x), this.Z(z)) : f.moveTo(this.X(x), this.Z(z)); on = wet; } f.stroke(); f.setLineDash([]); };
      seg(rows[1], "#c2410c", 1.5, [5, 4]); seg(rows[0], "#006d77", 2.5, []); }
    f.font = "14px Archivo, sans-serif"; f.textBaseline = "alphabetic"; f.fillStyle = "#566163"; f.textAlign = "left"; const small = W < 560, x2 = small ? 14 : 18; f.fillText(label, x2, 22);
    // the key sits on the same line when there is room, so the water gets the height
    const a = "with reefs", o = "same sea, no reefs", wa = f.measureText(a).width, k = small ? x2 : W - 18 - 24 - wa - 18 - 26 - f.measureText(o).width, y2 = small ? 40 : 22, m = k + 24 + wa + 18; f.fillStyle = "#111516"; f.fillText(a, k + 24, y2); f.fillText(o, m + 26, y2); f.fillStyle = "#006d77"; f.fillRect(k, y2 - 6, 18, 2.5);
    f.strokeStyle = "#c2410c"; f.lineWidth = 1.5; f.setLineDash([5, 4]); f.beginPath(); f.moveTo(m, y2 - 4); f.lineTo(m + 20, y2 - 4); f.stroke(); f.setLineDash([]); f.fillStyle = "#111516";
    const put = (t, x, y) => { f.lineWidth = 4; f.lineJoin = "round"; f.strokeStyle = "rgba(233,223,201,.9)"; f.strokeText(t, x, y); f.fillText(t, x, y); }; const L = 4 / FT * s, bx = W - (small ? 14 : 20) - L, by = H - 14; f.fillRect(bx, by, L, 2); f.fillRect(bx, by - 5, 2, 12); f.fillRect(bx + L - 2, by - 5, 2, 12); f.textAlign = "center"; put("4 ft", bx + L / 2, by - 9); f.textAlign = "left"; put("← Open sea", x2, H - 9); f.textAlign = "right"; put("Beach →", bx - 20, H - 9); f.textAlign = "left";
  }
}
