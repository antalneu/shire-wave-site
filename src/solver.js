import { solverWGSL } from "./solver.wgsl.js";
const U = GPUBufferUsage, MAXSTEP = 512;

export async function getDevice() {
  if (!navigator.gpu) return null;
  const a = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" }); if (!a) return null;
  const f = ["timestamp-query", "float32-filterable"].filter(x => a.features.has(x)), L = a.limits;
  if (L.maxStorageBuffersPerShaderStage < 10) return null;
  return a.requestDevice({ requiredFeatures: f, requiredLimits: { maxStorageBuffersPerShaderStage: 10, maxBufferSize: Math.min(L.maxBufferSize, 1 << 29), maxStorageBufferBindingSize: Math.min(L.maxStorageBufferBindingSize, 1 << 29) } });
}

export class Solver {
  /** o: nx, ny, ns (1 or 2; layer 0 has reefs, layer 1 is the same sea without them), dx, dt, x0, y0, bed Float32Array(nx*ny) */
  constructor(dev, o) {
    this.dev = dev; Object.assign(this, { ns: 1, ncomp: 0, x0: 0, y0: 0, tide: 0, cd: 0, reefH: .8364, reefLam: .70, nrel: 0, manning: .02, disp: 1, reefPhi: .30, n: 0, t: 0, probes: [], logN: 0, tau0: 0, phases: null, stat: 0 }, o);
    const N = this.N = this.nx * this.ny * this.ns, b = (size, x = 0) => dev.createBuffer({ size, usage: U.STORAGE | U.COPY_DST | U.COPY_SRC | x });
    this.S = b(N * 16); this.Zb = b(this.nx * this.ny * 8); this.E = b(N * 32); this.Da = b(N * 16); this.Db = b(N * 16); this.W = b(this.nx * this.ns * (this.ny + 128) * 8);
    this.C = b(256 * 32); this.M = b(N * 8); this.LOG = b(this.logSize || 65536 * 16); this.PR = b(256 * 4); this.cfg = dev.createBuffer({ size: 64, usage: U.UNIFORM | U.COPY_DST }); this.st = dev.createBuffer({ size: MAXSTEP * 256, usage: U.UNIFORM | U.COPY_DST });
    this.Z = new Float32Array(this.nx * this.ny * 2); for (let i = 0; i < this.nx * this.ny; i++) this.Z[2 * i] = o.bed[i]; dev.queue.writeBuffer(this.Zb, 0, this.Z);
  }
  async init() {
    const d = this.dev, V = GPUShaderStage.COMPUTE, m = d.createShaderModule({ code: this.patch ? this.patch(solverWGSL) : solverWGSL });
    const ty = ["uniform", "storage", "read-only-storage", "storage", "storage", "storage", "storage", "read-only-storage", "storage", "storage", "read-only-storage"];
    const g0 = d.createBindGroupLayout({ entries: ty.map((type, binding) => ({ binding, visibility: V, buffer: { type } })) }), g1 = d.createBindGroupLayout({ entries: [{ binding: 0, visibility: V, buffer: { type: "uniform", hasDynamicOffset: true, minBindingSize: 32 } }] });
    const layout = d.createPipelineLayout({ bindGroupLayouts: [g0, g1] });
    const mk = e => d.createComputePipelineAsync({ layout, compute: { module: m, entryPoint: e } });
    [this.pR, this.pX, this.pY, this.pU, this.pP] = await Promise.all(["rhs", "solveX", "solveY", "update", "probe"].map(mk));
    const bg = (a, b) => d.createBindGroup({ layout: g0, entries: [this.cfg, this.S, this.Zb, this.E, a, b, this.W, this.C, this.M, this.LOG, this.PR].map((buffer, binding) => ({ binding, resource: { buffer } })) });
    this.bg = [bg(this.Da, this.Db), bg(this.Db, this.Da)]; this.bs = d.createBindGroup({ layout: g1, entries: [{ binding: 0, resource: { buffer: this.st, size: 32 } }] });
    this.still(); return this;
  }
  setState(f) { // f(x, y, z, layer) -> [w, P, Q]
    const a = new Float32Array(this.N * 4); for (let l = 0, k = 0; l < this.ns; l++) for (let j = 0; j < this.ny; j++) for (let i = 0; i < this.nx; i++, k++) { const z = this.Z[2 * (j * this.nx + i)], v = f(this.x0 + i * this.dx, this.y0 + j * this.dx, z, l); a[4 * k] = Math.max(v[0], z); a[4 * k + 1] = v[1]; a[4 * k + 2] = v[2]; }
    this.dev.queue.writeBuffer(this.S, 0, a); const z = new Float32Array(this.N * 8); this.dev.queue.writeBuffer(this.E, 0, z); this.dev.queue.writeBuffer(this.Da, 0, z, 0, this.N * 4); this.dev.queue.writeBuffer(this.Db, 0, z, 0, this.N * 4); this.n = 0; this.logN = 0; this.stat = 0;
  }
  still() { this.setState(() => [this.tide, 0, 0]); }
  /** cov: fraction of each cell covered by reefs. height: their height in each cell (m); without it every reef is reefH tall. Packed as whole millimetres + half the cover. */
  setCover(cov, height) { for (let i = 0; i < cov.length; i++) this.Z[2 * i + 1] = cov[i] ? cov[i] * .5 + (height ? Math.round(height[i] * 1000) : 0) : 0; this.dev.queue.writeBuffer(this.Zb, 0, this.Z); }
  setProbes(list) { this.probes = list; if (list.length) this.dev.queue.writeBuffer(this.PR, 0, new Uint32Array(list)); }
  // keep each wave's phase when its frequency changes, so moving a slider never makes a jump
  setComps(c) { this.comps = c; this.ncomp = c.length; }
  writeComps() { if (!this.comps?.length) return; const a = new Float32Array(this.ncomp * 8); this.comps.forEach((q, i) => a.set([q.kx, q.ky, q.a, q.w, q.ph % (2 * Math.PI)], i * 8)); this.dev.queue.writeBuffer(this.C, 0, a); }
  /** Encode n steps. Call once per command encoder submission. dtide: change of still-water level spread over the n steps. */
  encode(enc, n, { log = false, ts, dtide = 0, tstat = 40 } = {}) {
    n = Math.min(n, MAXSTEP); this.writeComps(); const q = this.dev.queue, cb = new ArrayBuffer(64), u = new Uint32Array(cb), f = new Float32Array(cb);
    u.set([this.nx, this.ny, this.ns, this.ncomp]); f.set([this.dx, this.dt, this.x0, this.y0, this.tide, this.cd, this.reefH, this.reefLam], 4); u[12] = this.nrel; f[13] = this.manning; f[14] = this.disp; f[15] = this.reefPhi; q.writeBuffer(this.cfg, 0, cb);
    const sb = new ArrayBuffer(n * 256), su = new Uint32Array(sb), sf = new Float32Array(sb);
    for (let i = 0; i < n; i++) { const o = i * 64, N = this.n + i; this.stat++; sf[o] = (i + 1) * this.dt; su[o + 1] = N % 2; su[o + 2] = Math.min(N, 2); sf[o + 3] = dtide / n; const r = Math.min(1, (this.t + (i + 1) * this.dt) / (this.rampT || 1e-6)); sf[o + 4] = r * r * (3 - 2 * r); sf[o + 5] = Math.max(this.dt / tstat, 1 / this.stat); su[o + 6] = this.logN + i; su[o + 7] = this.probes.length; }
    q.writeBuffer(this.st, 0, sb);
    const p = enc.beginComputePass(ts ? { timestampWrites: ts } : {}), L = this.live || this.ns, wx = Math.ceil(this.nx / 16), wy = Math.ceil(this.ny / 8), lx = Math.ceil(this.ny * L / 64), ly = Math.ceil(this.nx * L / 64);
    for (let i = 0; i < n; i++) {
      p.setBindGroup(0, this.bg[(this.n + i) & 1]); p.setBindGroup(1, this.bs, [i * 256]);
      p.setPipeline(this.pR); p.dispatchWorkgroups(Math.ceil(this.nx / 8), Math.ceil(this.ny / 16), L); if (this.disp) { p.setPipeline(this.pX); p.dispatchWorkgroups(lx); p.setPipeline(this.pY); p.dispatchWorkgroups(ly); }
      p.setPipeline(this.pU); p.dispatchWorkgroups(wx, wy, L); if (log) { p.setPipeline(this.pP); p.dispatchWorkgroups(this.probes.length); }
    }
    p.end(); this.n += n; this.t += n * this.dt; if (log) this.logN += n; if (this.comps) for (const c of this.comps) c.ph = (c.ph + c.w * n * this.dt) % (2 * Math.PI);
  }
  /** Copy the first sea into the second one. While live = 1 only the first is worked out: without reefs both are the same. */
  twin() { this.live = 0; const e = this.dev.createCommandEncoder(), n = this.nx * this.ny, c = (b, w, o = 0) => { const t = this.dev.createBuffer({ size: n * w, usage: U.COPY_SRC | U.COPY_DST }); e.copyBufferToBuffer(b, o, t, 0, n * w); e.copyBufferToBuffer(t, 0, b, o + n * w, n * w); }; c(this.S, 16); c(this.E, 16); c(this.E, 16, this.N * 16); c(this.Da, 16); c(this.Db, 16); c(this.M, 8); this.dev.queue.submit([e.finish()]); }
  async run(steps, o = {}) { for (let k = 0; k < steps;) { const n = Math.min(MAXSTEP, steps - k), e = this.dev.createCommandEncoder(); this.encode(e, n, o); this.dev.queue.submit([e.finish()]); await this.dev.queue.onSubmittedWorkDone(); k += n; } }
  async read(buf, bytes = buf.size, off = 0) { const r = this.dev.createBuffer({ size: bytes, usage: U.MAP_READ | U.COPY_DST }), e = this.dev.createCommandEncoder(); e.copyBufferToBuffer(buf, off, r, 0, bytes); this.dev.queue.submit([e.finish()]); await r.mapAsync(GPUMapMode.READ); const a = new Float32Array(r.getMappedRange().slice(0)); r.destroy(); return a; }
  destroy() { for (const b of [this.S, this.Zb, this.E, this.Da, this.Db, this.W, this.C, this.M, this.LOG, this.PR, this.cfg, this.st]) b.destroy(); }
}
