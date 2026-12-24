// Decodes the reef GLB (Draco) off the main thread and merges its five parts into one vertex buffer. No vertex is moved.
importScripts("../vendor/draco/draco_wasm_wrapper.js");
const ready = fetch("../vendor/draco/draco_decoder.wasm").then(r => r.arrayBuffer()).then(wasmBinary => DracoDecoderModule({ wasmBinary }));
onmessage = async ({ data: { url, id } }) => {
  try {
    const [d, buf] = await Promise.all([ready, fetch(url).then(r => { if (!r.ok) throw Error("could not load " + url); return r.arrayBuffer(); })]);
    const v = new DataView(buf), n = v.getUint32(12, true), g = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 20, n))), bin = 28 + n;
    const meshes = g.meshes.map(m => {
      const x = m.primitives[0].extensions.KHR_draco_mesh_compression, bv = g.bufferViews[x.bufferView], by = new Int8Array(buf, bin + (bv.byteOffset || 0), bv.byteLength), dec = new d.Decoder(), db = new d.DecoderBuffer(), mesh = new d.Mesh();
      db.Init(by, by.length); if (!dec.DecodeBufferToMesh(db, mesh).ok()) throw Error("the reef model is damaged");
      const np = mesh.num_points(), nf = mesh.num_faces(); const attr = a => { const p = d._malloc(np * 12); dec.GetAttributeDataArrayForAllPoints(mesh, dec.GetAttributeByUniqueId(mesh, a), d.DT_FLOAT32, np * 12, p); const r = new Float32Array(d.HEAPF32.buffer, p, np * 3).slice(); d._free(p); return r; };
      const P = attr(x.attributes.POSITION), N = attr(x.attributes.NORMAL), p = d._malloc(nf * 12); dec.GetTrianglesUInt32Array(mesh, nf * 12, p); const I = new Uint32Array(d.HEAPF32.buffer, p, nf * 3).slice(); d._free(p); d.destroy(mesh); d.destroy(db); d.destroy(dec); return { P, N, I, np };
    });
    let nv = 0, ni = 0; for (const q of g.nodes) { nv += meshes[q.mesh].np; ni += meshes[q.mesh].I.length; }
    const vb = new ArrayBuffer(nv * 16), f = new Float32Array(vb), s = new Int8Array(vb), idx = new Uint32Array(ni); let a = 0, b = 0, piece; // piece: the triangles of the lowest layer, which is exactly one SHIRE piece
    for (const q of g.nodes) {
      const m = meshes[q.mesh], [tx, ty, tz] = q.translation || [0, 0, 0], [x, y, z, w] = q.rotation || [0, 0, 0, 1];
      const rot = (X, Y, Z) => { const u = 2 * (y * Z - z * Y), k = 2 * (z * X - x * Z), t = 2 * (x * Y - y * X); return [X + w * u + y * t - z * k, Y + w * k + z * u - x * t, Z + w * t + x * k - y * u]; };
      for (let i = 0; i < m.np; i++) { const p = rot(m.P[3 * i], m.P[3 * i + 1], m.P[3 * i + 2]), o = rot(m.N[3 * i], m.N[3 * i + 1], m.N[3 * i + 2]), j = a + i; f[4 * j] = p[0] + tx; f[4 * j + 1] = p[1] + ty; f[4 * j + 2] = p[2] + tz; for (let c = 0; c < 3; c++) s[16 * j + 12 + c] = Math.round(o[c] * 127); }
      for (let i = 0; i < m.I.length; i++) idx[b + i] = m.I[i] + a; if (q.name === "tier0") piece = [b, m.I.length]; a += m.np; b += m.I.length;
    }
    postMessage({ id, vb, idx, piece }, [vb, idx.buffer]);
  } catch (e) { postMessage({ id, error: String(e.message || e) }); }
};
