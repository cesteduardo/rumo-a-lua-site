/* Rumo à Lua: cena da página em WebGPU. Tudo procedural, sem textura nem modelo.
   Laço de quadro sem alocação: buffers, descritores e textos são criados uma vez. */
'use strict';
(function () {
  const doc = document;
  const body = doc.body;
  const Q = new URLSearchParams(location.search);
  const VOO = Q.has('voo');     // voo roteirizado de 60 s
  const PERF = Q.has('perf');   // registra tempos de GPU e de quadro
  const CAP = Q.has('cap');     // captura determinística (verificação)
  const canvas = doc.getElementById('cena');

  /* ================================================================ WGSL */
  const COMMON = /* wgsl */ `
struct Uni { res: vec4f, a: vec4f, rk: vec4f, b: vec4f, c: vec4f, d: vec4f };
@group(0) @binding(0) var<uniform> U: Uni;
const M2 = mat2x2f(0.8, 0.6, -0.6, 0.8);
const M3 = mat3x3f(0.00, 0.80, 0.60, -0.80, 0.36, -0.48, -0.60, -0.48, 0.64);
const INK = vec3f(0.15, 0.14, 0.18);

fn pcg(n: u32) -> u32 { var h = n * 747796405u + 2891336453u; h = ((h >> ((h >> 28u) + 4u)) ^ h) * 277803737u; return (h >> 22u) ^ h; }
fn h2(p: vec2i) -> f32 { return f32(pcg(bitcast<u32>(p.x) + pcg(bitcast<u32>(p.y)))) * 2.3283064e-10; }
fn h3(p: vec3i) -> f32 { return f32(pcg(bitcast<u32>(p.x) + pcg(bitcast<u32>(p.y) + pcg(bitcast<u32>(p.z))))) * 2.3283064e-10; }
fn vn(p: vec2f) -> f32 {
  let i = vec2i(floor(p)); let f = fract(p);
  let u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  return mix(mix(h2(i), h2(i + vec2i(1, 0)), u.x), mix(h2(i + vec2i(0, 1)), h2(i + vec2i(1, 1)), u.x), u.y);
}
// ruído de gradiente 3D (sem o aspecto quadriculado do ruído de valor)
fn g3(i: vec3i, f: vec3f) -> f32 {
  let h = pcg(bitcast<u32>(i.x) + pcg(bitcast<u32>(i.y) + pcg(bitcast<u32>(i.z))));
  let g = vec3f(f32(h & 1023u), f32((h >> 10u) & 1023u), f32((h >> 20u) & 1023u)) * (1.0 / 511.5) - 1.0;
  return dot(g, f);
}
fn vn3(p: vec3f) -> f32 {
  let i = vec3i(floor(p)); let f = fract(p);
  let u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  let a = mix(mix(g3(i, f), g3(i + vec3i(1, 0, 0), f - vec3f(1.0, 0.0, 0.0)), u.x),
              mix(g3(i + vec3i(0, 1, 0), f - vec3f(0.0, 1.0, 0.0)), g3(i + vec3i(1, 1, 0), f - vec3f(1.0, 1.0, 0.0)), u.x), u.y);
  let b = mix(mix(g3(i + vec3i(0, 0, 1), f - vec3f(0.0, 0.0, 1.0)), g3(i + vec3i(1, 0, 1), f - vec3f(1.0, 0.0, 1.0)), u.x),
              mix(g3(i + vec3i(0, 1, 1), f - vec3f(0.0, 1.0, 1.0)), g3(i + vec3i(1, 1, 1), f - vec3f(1.0, 1.0, 1.0)), u.x), u.y);
  return 0.5 + 0.62 * mix(a, b, u.z);
}
fn fbm(p0: vec2f, oct: i32) -> f32 {
  var p = p0; var a = 0.5; var s = 0.0; var n = 0.0;
  for (var i = 0; i < oct; i++) { s += a * vn(p); n += a; p = M2 * p * 2.03 + vec2f(1.7, 9.2); a *= 0.5; }
  return s / n;
}
fn fbm3(p0: vec3f, oct: i32) -> f32 {
  var p = p0; var a = 0.5; var s = 0.0; var n = 0.0;
  for (var i = 0; i < oct; i++) { s += a * vn3(p); n += a; p = M3 * p * 2.02 + vec3f(3.1, 1.7, 5.3); a *= 0.5; }
  return s / n;
}
fn sst(a: f32, b: f32, x: f32) -> f32 { let k = clamp((x - a) / (b - a), 0.0, 1.0); return k * k * (3.0 - 2.0 * k); }
fn cov(d: f32, w: f32) -> f32 { return clamp(0.5 - d / w, 0.0, 1.0); }
fn smin(a: f32, b: f32, k: f32) -> f32 { let h = max(k - abs(a - b), 0.0) / k; return min(a, b) - h * h * k * 0.25; }
fn sdBox(p: vec2f, b: vec2f, r: f32) -> f32 { let q = abs(p) - b + r; return length(max(q, vec2f(0.0))) + min(max(q.x, q.y), 0.0) - r; }
fn sdSeg(p: vec2f, a: vec2f, b: vec2f) -> f32 { let pa = p - a; let ba = b - a; let h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0); return length(pa - ba * h); }
fn sdEll(p: vec2f, r: vec2f) -> f32 { return (length(p / r) - 1.0) * min(r.x, r.y); }
fn sdTrap(p0: vec2f, r1: f32, r2: f32, he: f32) -> f32 {
  let k1 = vec2f(r2, he); let k2 = vec2f(r2 - r1, 2.0 * he);
  let p = vec2f(abs(p0.x), p0.y);
  let ca = vec2f(p.x - min(p.x, select(r2, r1, p.y < 0.0)), abs(p.y) - he);
  let cb = p - k1 + k2 * clamp(dot(k1 - p, k2) / dot(k2, k2), 0.0, 1.0);
  let s = select(1.0, -1.0, cb.x < 0.0 && ca.y < 0.0);
  return s * sqrt(min(dot(ca, ca), dot(cb, cb)));
}
fn layc(base: vec3f, d: f32, c: vec3f, pw: f32, lw: f32) -> vec3f {
  let a = cov(d - 0.5 * lw, pw);
  let k = clamp(0.5 + (d + 0.5 * lw) / pw, 0.0, 1.0);
  return mix(base, mix(c, INK, k), a);
}
fn scr(fc: vec2f) -> vec2f { return vec2f(fc.x - 0.5 * U.res.x, 0.5 * U.res.y - fc.y) / U.res.y; }
@vertex fn vsFull(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  return vec4f(f32(i32(i & 1u) * 4 - 1), f32(i32(i >> 1u) * 4 - 1), 0.0, 1.0);
}

// nuvem em aquarela: banda de altitude no mundo, contorno molhado, barriga sombreada
fn cloud(p: vec2f, K: f32, lo: f32, hi: f32, sc: f32, sd: f32, bias: f32) -> vec4f {
  let t = U.a.y;
  let wy = p.y + t * K;
  let band = sst(lo, lo + 1.2, wy) * sst(hi, hi - 1.8, wy);
  if (band < 0.01) { return vec4f(0.0); }
  let q = vec2f(p.x * sc + sd + U.a.x * 0.006, wy * sc * 1.55);
  // pouca torção: cúmulos arredondados, sem dedos
  let w = vec2f(fbm(q * 0.5 + vec2f(sd, 1.3), 2), fbm(q * 0.5 + vec2f(4.7, sd), 2));
  let qq = q + 0.55 * (w - 0.5);
  let n = fbm(qq, 4) + 0.010 * (vn(qq * 13.0) - 0.5);
  let th = mix(0.89, 0.675, band) + 0.03 * sst(40.0, 60.0, K) + bias;
  let dn = n - th;
  if (dn < -0.04) { return vec4f(0.0); }
  let alt = sst(0.10, 0.32, t);
  // 1ª passada: lavagem larga e translúcida, que enche os buracos e vira mancha (não anel)
  let dn0 = dn + 0.028;
  let a0 = sst(-0.004, 0.004, dn0) * 0.34;
  let u = mix(vec3f(0.91, 0.93, 0.96), vec3f(0.82, 0.86, 0.93), alt) * (1.0 - 0.10 * exp(-max(dn0, 0.0) / 0.008));
  // 2ª passada: a nuvem, papel quase branco, borda molhada de largura variável e barriga fundida
  let cv = sst(-0.004, 0.004, dn);
  let nd = fbm(qq - vec2f(0.0, 0.14), 3);
  let shm = sst(0.03, -0.06, nd - (th + 0.02)) * sst(0.0, 0.04, dn) * 0.6;
  let lit = mix(vec3f(1.0, 0.985, 0.955), vec3f(0.975, 0.98, 0.99), alt);
  let shd = mix(vec3f(0.84, 0.86, 0.91), vec3f(0.74, 0.78, 0.88), alt);
  var c = mix(lit, shd, shm);
  let rw = 0.004 + 0.010 * vn(qq * 2.7 + 5.0);
  c *= 1.0 - 0.17 * exp(-max(dn, 0.0) / rw);
  let A = cv + a0 * (1.0 - cv);
  return vec4f((c * cv + u * a0 * (1.0 - cv)) / max(A, 1e-4), A);
}
`;

  const SCENE = /* wgsl */ `
@group(0) @binding(1) var<storage, read> P: array<vec4f>;

fn skyGrad(p: vec2f, t: f32) -> vec3f {
  let y = clamp(p.y + 0.5, 0.0, 1.0);
  let k1 = smoothstep(0.06, 0.30, t);
  let k2 = smoothstep(0.26, 0.46, t);
  let k3 = smoothstep(0.40, 0.60, t);
  var top = mix(vec3f(0.77, 0.87, 0.86), vec3f(0.55, 0.69, 0.82), k1);
  var bot = mix(vec3f(0.97, 0.945, 0.86), vec3f(0.89, 0.92, 0.90), k1);
  top = mix(top, vec3f(0.19, 0.25, 0.43), k2); bot = mix(bot, vec3f(0.50, 0.62, 0.78), k2);
  top = mix(top, vec3f(0.115, 0.105, 0.16), k3); bot = mix(bot, vec3f(0.16, 0.15, 0.22), k3);
  return mix(bot, top, smoothstep(0.0, 1.0, y));
}

fn starLayer(p: vec2f, cell: f32, par: f32, sd: i32, px: f32) -> vec3f {
  let q = vec2f(p.x, p.y + U.a.y * par) / cell;
  let id = vec2i(floor(q)) + vec2i(sd, sd * 7);
  let r0 = h2(id);
  if (r0 < 0.5) { return vec3f(0.0); }
  let f = fract(q) - 0.5;
  let o = vec2f(h2(id + vec2i(17, 3)), h2(id + vec2i(5, 41))) - 0.5;
  let dpx = length(f - o * 0.6) * cell / px;
  let sz = mix(1.15, 2.4, pow(h2(id + vec2i(9, 9)), 3.0));
  let tw = 0.88 + 0.12 * sin(U.a.x * (0.5 + r0) + r0 * 40.0);
  let b = (sst(sz + 1.4, sz - 0.8, dpx) + 0.12 * exp(-dpx / (sz * 2.5)) * step(1.9, sz)) * tw;
  let tint = mix(vec3f(1.0, 0.93, 0.82), vec3f(0.82, 0.88, 1.0), h2(id + vec2i(2, 77)));
  return tint * b * mix(0.30, 1.0, (r0 - 0.5) * (r0 - 0.5) * 4.0);
}

fn craterL(s: vec2f, sc: f32, sd: i32, pxs: f32, base: vec3f, keep: f32) -> vec3f {
  let q = s * sc;
  let id = vec2i(floor(q)) + vec2i(sd, sd * 3);
  if (h2(id) > keep) { return base; }
  let f = fract(q);
  let cp = vec2f(0.3 + 0.4 * h2(id + vec2i(3, 1)), 0.3 + 0.4 * h2(id + vec2i(1, 7)));
  let rr = mix(0.13, 0.29, h2(id + vec2i(5, 5)));
  let v = (f - cp) / rr;
  let dl = length(v);
  if (dl > 1.35) { return base; }
  let aa = max(pxs * sc / rr, 0.03);
  let side = dot(v, vec2f(0.79, 0.61));
  let inside = sst(1.0 + aa, 1.0 - aa, dl);
  var o = base * mix(1.0, 0.965 - 0.15 * sst(-0.3, 0.9, side), inside);
  let rim = sst(0.98 - aa, 1.05, dl) * sst(1.33, 1.06, dl);
  o *= 1.0 + 0.07 * rim * clamp(side / max(dl, 0.01), -1.0, 1.0);
  return o;
}

fn moonCol(p: vec2f, t: f32, px: f32, col: vec3f) -> vec3f {
  let e = smoothstep(0.46, 1.0, t);
  let c = vec2f(mix(U.d.y, U.c.w, e), mix(U.d.z, 0.93, e * e));
  let r = U.d.w * pow(U.c.y / U.d.w, pow(e, 1.4));
  let d = (p - c) / r;
  let L = length(d);
  let day = 1.0 - smoothstep(0.28, 0.48, t);
  var o = col;
  let hg = exp(-max(L - 1.0, 0.0) * r / mix(0.07, 0.05, day));
  o = mix(o, vec3f(1.0, 0.97, 0.88), hg * mix(0.16, 0.32, day) * sst(1.0 - 1.5 * px / r, 1.0 + 1.5 * px / r, L));
  if (L < 1.03) {
    let z = sqrt(max(1.0 - L * L, 0.0));
    let n = vec3f(d, z);
    let s = d / (1.0 + z);
    var b = vec3f(0.965, 0.935, 0.855);
    let m = fbm3(n * 1.5 + vec3f(2.0, 5.0, 1.0), 4);
    b = mix(b, vec3f(0.74, 0.74, 0.74), sst(0.50, 0.63, m) * 0.75);
    b *= 0.93 + 0.10 * fbm3(n * 6.0 + 11.0, 3);
    let pxs = px / r * 0.5;
    b = craterL(s, 3.0, 11, pxs, b, 0.55);
    b = craterL(s, 6.5, 23, pxs, b, 0.38);
    b = craterL(s, 13.0, 37, pxs, b, 0.24);
    if (r > 0.22) { b = mix(b, craterL(s, 27.0, 51, pxs, b, 0.16), sst(0.22, 0.34, r)); }
    let lam = dot(n, normalize(vec3f(0.62, 0.42, 0.66)));
    b *= mix(0.60, 1.0, sst(-0.30, 0.35, lam));
    b *= 1.0 - 0.08 * sst(0.80, 1.0, L);
    b = mix(b, col, day * 0.22);
    let pw = 1.3 * px / r;
    let ew = L + 0.006 * (vn(d * 6.0 + 3.0) - 0.5);
    o = mix(o, b, sst(1.0 + pw, 1.0 - pw, ew));
  }
  return o;
}

fn earthCol(p: vec2f, t: f32, px: f32, col: vec3f) -> vec3f {
  let a = smoothstep(0.33, 0.45, t);
  if (a <= 0.0) { return col; }
  let e = smoothstep(0.42, 0.98, t);
  let R = 3.4 * exp(-3.88 * e);
  let topY = mix(-0.80, -0.41, a) + 0.16 * smoothstep(0.0, 0.5, e);
  let c = vec2f(mix(-0.26 * U.a.z, U.c.z, sqrt(e)), topY - R);
  let d = (p - c) / R;
  let L = length(d);
  let Ls = normalize(vec3f(0.62, 0.42, 0.66));
  var o = col;
  let th = 0.012 + 0.05 * R / (R + 0.6);
  let gl = exp(-max(L - 1.0, 0.0) * R / th) * sst(1.0 - 1.5 * px / R, 1.0 + 1.5 * px / R, L) * a;
  // detalhe conforme o tamanho na tela: oitavas finas demais viram serrilhado
  let lod = log2(max(R * U.res.y, 1.0));
  let oct = i32(clamp(lod - 2.2, 2.0, 6.0));
  let oc2 = i32(clamp(lod - 3.0, 2.0, 5.0));
  let lg = 0.35 + 0.65 * sst(-0.6, 0.7, dot(d / max(L, 1e-4), normalize(Ls.xy)));
  o = mix(o, vec3f(0.58, 0.78, 1.0), gl * 0.75 * lg);
  o += vec3f(0.10, 0.16, 0.26) * gl * gl * lg;
  let rim = exp(-max(L - 1.0, 0.0) * R / (0.35 * th)) * sst(1.0 - 1.5 * px / R, 1.0 + 1.5 * px / R, L) * a;
  o = mix(o, vec3f(0.86, 0.96, 1.0), rim * 0.65 * lg);
  if (L < 1.02) {
    let z = sqrt(max(1.0 - L * L, 0.0));
    let n = vec3f(d, z);
    let an = U.a.x * 0.015 + 2.1;
    let cs = cos(an); let sn = sin(an);
    let n0 = vec3f(n.x, 0.62 * n.y - 0.78 * n.z, 0.78 * n.y + 0.62 * n.z);
    let nr = vec3f(cs * n0.x + sn * n0.z, n0.y, -sn * n0.x + cs * n0.z);
    let land = fbm3(nr * 2.1 + 4.0, oct);
    let zf = max(z, 0.12);
    let fwl = max(2.2 * px / (R * zf), 0.0015);
    let lm = sst(0.525 - fwl, 0.525 + fwl, land);
    var b = mix(vec3f(0.27, 0.42, 0.56), vec3f(0.42, 0.59, 0.66), sst(0.40, 0.515, land));
    let dry = fbm3(nr * 3.0 + 9.0, 3);
    let lc = mix(vec3f(0.55, 0.64, 0.44), vec3f(0.79, 0.71, 0.54), sst(0.48, 0.62, dry));
    b = mix(b, lc * (0.9 + 0.15 * fbm3(nr * 12.0, 2)), lm);
    b = mix(b, vec3f(0.95, 0.96, 0.97), sst(0.935, 0.945, nr.y + 0.05 * (land - 0.5)));
    b *= 1.0 - 0.16 * exp(-abs(land - 0.525) / 0.008);
    let cl = fbm3(nr * 3.6 + vec3f(U.a.x * 0.006, 1.0, 3.0), oc2);
    b = mix(b, vec3f(0.96, 0.96, 0.95), sst(0.62 - 1.6 * fwl, 0.62 + 1.6 * fwl, cl) * 0.92);
    b *= 0.95 + 0.07 * vn(d * R * 180.0);
    let lam = dot(n, Ls);
    b *= mix(0.16, 1.0, sst(-0.12, 0.30, lam));
    b = mix(b, vec3f(0.55, 0.74, 0.96), pow(1.0 - z, 3.0) * 0.55 * sst(-0.2, 0.4, lam));
    let pw = 1.3 * px / R;
    o = mix(o, b, sst(1.0 + pw, 1.0 - pw, L) * a);
  }
  return o;
}

fn tree(p: vec2f, bs: vec2f, s: f32, sd: f32, fade: f32, px: f32, col: vec3f) -> vec3f {
  let q = (p - bs) / s;
  if (abs(q.x) > 0.62 || q.y < -0.08 || q.y > 1.25) { return col; }
  let pxl = px / s;
  let haze = vec3f(0.70, 0.79, 0.78);
  var o = col;
  let tw = mix(0.075, 0.042, clamp(q.y / 0.6, 0.0, 1.0));
  let trunk = max(abs(q.x + 0.03 * sin(q.y * 5.0 + sd)) - tw, max(-q.y - 0.04, q.y - 0.62));
  let br = min(sdSeg(q, vec2f(0.0, 0.30), vec2f(-0.23, 0.56)) - 0.024, sdSeg(q, vec2f(0.0, 0.36), vec2f(0.21, 0.60)) - 0.021);
  let tr = min(trunk, br);
  var tc = mix(vec3f(0.48, 0.37, 0.28), vec3f(0.33, 0.26, 0.21), sst(-0.01, 0.04, q.x));
  tc *= 0.92 + 0.12 * vn(q * vec2f(30.0, 6.0) + sd);
  o = mix(o, mix(tc, haze, fade), cov(tr, pxl * 1.5));
  var cd = length(q - vec2f(0.0, 0.80)) - 0.26;
  cd = smin(cd, length(q - vec2f(-0.25, 0.64)) - 0.19, 0.09);
  cd = smin(cd, length(q - vec2f(0.26, 0.67)) - 0.20, 0.09);
  cd = smin(cd, length(q - vec2f(-0.11, 0.97)) - 0.18, 0.09);
  cd = smin(cd, length(q - vec2f(0.15, 0.94)) - 0.17, 0.09);
  cd += 0.065 * (fbm(q * 7.0 + sd, 4) - 0.5);
  if (cd < 0.02) {
    let clump = fbm(q * 11.0 + sd * 3.0, 3);
    let up = clamp((q.y - 0.55) / 0.5, 0.0, 1.0) - 0.4 * q.x + 0.45 * (clump - 0.5);
    var c = mix(vec3f(0.33, 0.45, 0.31), vec3f(0.50, 0.62, 0.40), sst(0.15, 0.6, up));
    c = mix(c, vec3f(0.67, 0.76, 0.51), sst(0.58, 0.85, up) * 0.85);
    c *= 1.0 - 0.10 * sst(0.56, 0.60, fbm(q * 7.0 + sd * 2.0, 3)) * sst(0.9, 0.5, up);
    c *= 1.0 - 0.12 * exp(min(cd, 0.0) / 0.03);
    o = mix(o, mix(c, haze, fade), cov(cd, pxl * 1.6) * 0.97);
  }
  return o;
}

fn groundCol(p: vec2f, t: f32, px: f32, col: vec3f) -> vec3f {
  var o = col;
  let hx = 0.5 * U.a.z;
  let haze = vec3f(0.69, 0.79, 0.74);
  // morros distantes e mata
  let hy = -0.11 - t * 5.0;
  let hn = fbm(vec2f(p.x * 2.4, 3.0), 4);
  let hl = hy + 0.055 * hn + 0.018 * sin(p.x * 2.2 + 1.0);
  o = mix(o, haze, cov(p.y - hl, px * 1.5) * 0.75);
  let tl = p.y - (hl + 0.022 + 0.045 * fbm(vec2f(p.x * 11.0, 1.0), 4));
  o = mix(o, vec3f(0.58, 0.71, 0.63), cov(tl, px * 1.5) * 0.55);
  o = mix(o, vec3f(0.70, 0.79, 0.64), sst(hl - 0.05, hl - 0.16, p.y) * cov(p.y - hl, px * 1.5));
  // casinha azulada ao fundo
  let hp = p - vec2f(-0.06 * hx / 0.889, hy + 0.035);
  let hb = sdBox(hp - vec2f(0.0, 0.024), vec2f(0.052, 0.038), 0.002);
  let rf = sdTrap(hp - vec2f(0.0, 0.082), 0.068, 0.004, 0.022);
  let hc = vec3f(0.63, 0.72, 0.78);
  let hu = min(hb, rf);
  var hcol = select(hc * (1.0 - 0.08 * sst(0.0, 0.05, hp.x)), hc * 0.86, rf < hb);
  hcol *= (0.95 + 0.07 * fbm(hp * 60.0, 2)) * (1.0 - 0.10 * exp(min(hu, 0.0) / 0.004));
  o = mix(o, hcol, cov(hu, px * 1.5));
  o = mix(o, o * vec3f(0.80, 0.86, 0.80), cov(sdEll(hp - vec2f(0.0, -0.014), vec2f(0.075, 0.008)), px * 3.0) * 0.6);
  o = mix(o, hc * 0.72, cov(sdBox(hp - vec2f(0.018, 0.016), vec2f(0.009, 0.018), 0.001), px * 1.5) * 0.8);
  o = mix(o, hc * 0.78, cov(sdBox(hp - vec2f(-0.024, 0.034), vec2f(0.011, 0.009), 0.001), px * 1.5) * 0.8);
  // campo
  let gy = -0.215 - t * 9.0;
  let gf = p.y - (gy + 0.010 * fbm(vec2f(p.x * 5.0, 7.0), 3));
  let dep = clamp((gy - p.y) / 0.32, 0.0, 1.0);
  var g = mix(vec3f(0.74, 0.81, 0.64), vec3f(0.53, 0.65, 0.41), dep);
  g *= 0.91 + 0.16 * fbm(vec2f(p.x * 4.0, (p.y - gy) * 9.0 / (0.4 + dep)), 4);
  g *= 1.0 - 0.07 * sst(0.58, 0.66, fbm(vec2f(p.x * 9.0, (p.y - gy) * 18.0), 3)) * dep;
  o = mix(o, g, cov(gf, px * 1.5));
  // árvores: as de trás primeiro, mais claras
  let ty = -0.40 - t * 12.0;
  o = tree(p, vec2f(-hx + 0.30, ty + 0.11 + t * 2.0), 0.46, 2.0, 0.32, px, o);
  o = tree(p, vec2f(hx - 0.30, ty + 0.13 + t * 2.5), 0.40, 4.0, 0.36, px, o);
  o = tree(p, vec2f(-hx + 0.05, ty), 0.70, 1.0, 0.0, px, o);
  o = tree(p, vec2f(hx - 0.04, ty), 0.64, 3.0, 0.0, px, o);
  // plataforma de lançamento
  let sc = U.rk.z;
  let pb = vec2f(U.b.z, U.b.w);
  let lw = 1.5 * px;
  let sdw = length((p - pb - vec2f(0.0, -0.05 * sc)) / vec2f(0.33 * sc, 0.035 * sc)) - 1.0;
  o = mix(o, o * vec3f(0.70, 0.76, 0.68), cov(sdw, 0.35) * 0.55);
  let fr = sdBox(p - pb - vec2f(0.0, -0.038 * sc), vec2f(0.205 * sc, 0.016 * sc), 0.003 * sc);
  let zz = (p.x - p.y) / (0.028 * sc);
  let hz = sst(0.25 - 0.06, 0.25 + 0.06, abs(fract(zz) - 0.5));
  o = layc(o, fr, mix(vec3f(0.26, 0.25, 0.29), vec3f(0.93, 0.74, 0.25), hz), px, lw);
  let tp = sdBox(p - pb - vec2f(0.0, -0.011 * sc), vec2f(0.22 * sc, 0.012 * sc), 0.004 * sc);
  o = layc(o, tp, vec3f(0.74, 0.73, 0.70), px, lw);
  return o;
}

@fragment fn fsBg(@builtin(position) fc: vec4f) -> @location(0) vec4f {
  let p = scr(fc.xy);
  let px = 1.0 / U.res.y;
  let t = U.a.y;
  let k3 = smoothstep(0.40, 0.60, t);
  // lavagem de aquarela (derivadas antes de qualquer desvio)
  let wq = vec2f(p.x, p.y + t * 4.0) * 1.5;
  let w1 = vec2f(fbm(wq * 0.8 + vec2f(3.1, 1.7), 3), fbm(wq * 0.8 + vec2f(8.3, 2.8), 3));
  let wn = fbm(wq + 1.8 * w1, 4);
  let fw = max(fwidth(wn), 1e-4);
  var col = skyGrad(p, t);
  col *= 1.0 + (wn - 0.5) * mix(0.05, 0.14, k3);
  let bloom = smoothstep(0.50, 0.575, wn) * (1.0 - smoothstep(0.575, 0.575 + 2.0 * fw + 0.003, wn));
  col *= 1.0 - bloom * 0.012 * (1.0 - k3);
  col = mix(col, vec3f(0.27, 0.23, 0.33), smoothstep(0.40, 0.85, wn) * k3 * 0.22);
  if (t > 0.36) {
    let sv = smoothstep(0.38, 0.55, t) * sst(0.55, 0.30, dot(col, vec3f(0.3, 0.5, 0.2)));
    col += (starLayer(p, 0.045, 2.5, 0, px) + 0.7 * starLayer(p, 0.026, 1.5, 91, px)) * sv;
  }
  col = moonCol(p, t, px, col);
  col = earthCol(p, t, px, col);
  let c1 = cloud(p, 22.0, 0.15, 8.6, 1.6, 3.0, 0.0);
  col = mix(col, mix(c1.rgb, skyGrad(p, t), 0.18), c1.a);
  if (t < 0.1) { col = groundCol(p, t, px, col); }
  let c2 = cloud(p, 38.0, 2.0, 12.6, 1.15, 7.0, 0.0);
  col = mix(col, c2.rgb, c2.a);
  return vec4f(col, 1.0);
}

/* ---------- fumaça (instâncias) ---------- */
struct SV { @builtin(position) pos: vec4f, @location(0) uv: vec2f, @location(1) k: vec4f };
@vertex fn vsSmoke(@builtin(vertex_index) i: u32, @builtin(instance_index) n: u32) -> SV {
  var cs = array<vec2f, 6>(vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(-1.0, 1.0), vec2f(-1.0, 1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0));
  let a = P[n * 2u];
  let b = P[n * 2u + 1u];
  let k = cs[i];
  var o: SV;
  o.uv = k;
  o.k = vec4f(b.x, b.y, b.z, a.w);
  if (a.w < 0.003) { o.pos = vec4f(2.0, 2.0, 2.0, 1.0); return o; }
  let w = a.xy + k * a.z;
  o.pos = vec4f(2.0 * w.x * U.res.y / U.res.x, 2.0 * w.y, 0.0, 1.0);
  return o;
}
@fragment fn fsSmoke(v: SV) -> @location(0) vec4f {
  let r = length(v.uv);
  if (r > 1.0) { discard; }
  let sd = v.k.x * 37.0;
  let n = fbm(v.uv * 1.6 + vec2f(sd, sd * 0.7 + v.k.y * 0.6), 3);
  let f = r - (0.52 + 0.40 * n);
  let cv = sst(0.07, -0.05, f);
  let edge = exp(min(f, 0.0) / 0.11);
  let sh = sst(-0.4, 0.9, -v.uv.y * 0.9 + v.uv.x * 0.4);
  var c = mix(vec3f(0.975, 0.96, 0.925), vec3f(0.72, 0.72, 0.74), sh * 0.8);
  c = mix(c, vec3f(0.66, 0.68, 0.76), v.k.z);
  c *= 1.0 - 0.10 * edge;
  let al = cv * v.k.w * (0.55 + 0.45 * edge);
  return vec4f(c * al, al);
}

/* ---------- foguete ---------- */
struct RV { @builtin(position) pos: vec4f, @location(0) q: vec2f };
@vertex fn vsRocket(@builtin(vertex_index) i: u32) -> RV {
  var cs = array<vec2f, 6>(vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(-1.0, 1.0), vec2f(-1.0, 1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0));
  let k = cs[i];
  let q = vec2f(k.x * 0.24, mix(-1.0, 0.53, k.y * 0.5 + 0.5));
  let s = U.rk.z; let an = U.rk.w;
  let c = cos(an); let sn = sin(an);
  let w = U.rk.xy + s * vec2f(c * q.x - sn * q.y, sn * q.x + c * q.y);
  var o: RV;
  o.pos = vec4f(2.0 * w.x * U.res.y / U.res.x, 2.0 * w.y, 0.0, 1.0);
  o.q = q;
  return o;
}
fn cyl(c: vec3f, u: f32, pu: f32) -> vec3f {
  let sh = sst(0.32 - pu, 0.32 + pu, u);
  let hl = sst(-0.80 - pu, -0.80 + pu, u) * sst(-0.52 + pu, -0.52 - pu, u);
  return mix(c * (1.0 - 0.22 * sh), vec3f(1.0), 0.20 * hl);
}
fn lay(acc: vec4f, d: f32, c: vec3f, pw: f32, lw: f32) -> vec4f {
  let a = cov(d - 0.5 * lw, pw);
  let k = clamp(0.5 + (d + 0.5 * lw) / pw, 0.0, 1.0);
  return vec4f(mix(c, INK, k) * a + acc.rgb * (1.0 - a), a + acc.a * (1.0 - a));
}
fn inkLine(acc: vec4f, d: f32, pw: f32, lw: f32, m: f32) -> vec4f {
  let k = cov(abs(d) - 0.5 * lw, pw) * m;
  return vec4f(mix(acc.rgb, INK * acc.a, k), acc.a);
}
fn flame(acc: vec4f, q: vec2f, o: vec2f, w0: f32, L: f32, tm: f32, pw: f32, sd: f32) -> vec4f {
  if (L < 0.004) { return acc; }
  let y = (o.y - q.y) / L;
  if (y < -0.05 || y > 1.2) { return acc; }
  let n = fbm(vec2f(q.x * 26.0 + sd, q.y * 9.0 + tm * 6.0), 3);
  let x = q.x - o.x - 0.007 * sin(y * 8.0 - tm * 13.0 + sd) * y;
  let prof = pow(clamp(1.0 - y, 0.0, 1.0), 0.62) * (1.0 + 0.5 * y * (1.0 - y));
  let w = w0 * prof * (0.80 + 0.42 * n);
  let d = max(max(abs(x) - w, -y * L), (y - 0.97) * L);
  let a = cov(d, pw * 1.6);
  let r = clamp(abs(x) / max(w, 1e-4), 0.0, 1.0);
  let core = sst(0.60, 0.15, r + 0.65 * y);
  let mid = sst(1.0, 0.45, r + 0.35 * y);
  var c = mix(vec3f(0.94, 0.38, 0.16), vec3f(1.0, 0.70, 0.27), mid);
  c = mix(c, vec3f(1.0, 0.96, 0.80), core);
  let al = a * mix(1.0, 0.7, y);
  return vec4f(c * al + acc.rgb * (1.0 - al), al + acc.a * (1.0 - al));
}
@fragment fn fsRocket(v: RV) -> @location(0) vec4f {
  let q = v.q;
  let pw = 1.0 / (U.res.y * U.rk.z);
  let lw = 1.6 * pw;
  let tm = U.a.x;
  let tb = U.b.y;
  // tábuas do barril (derivada antes dos desvios)
  let by = q.y - 0.125;
  let yy = clamp(by / 0.098, -1.0, 1.0);
  let bhw = 0.079 + 0.011 * (1.0 - yy * yy);
  let th = asin(clamp(q.x / bhw, -1.0, 1.0));
  let thw = fwidth(th);
  var acc = vec4f(0.0);
  acc = flame(acc, q, vec2f(0.0, -0.488), 0.056, (0.21 + 0.17 * tb) * U.b.x, tm, pw, 0.0);
  acc = flame(acc, q, vec2f(-0.122, -0.385), 0.021, 0.15 * tb, tm, pw, 3.0);
  acc = flame(acc, q, vec2f(0.122, -0.385), 0.021, 0.15 * tb, tm, pw, 7.0);
  // motores laterais
  let ax = abs(q.x);
  let bq = vec2f(ax - 0.122, q.y);
  acc = lay(acc, sdBox(vec2f(ax - 0.098, q.y + 0.27), vec2f(0.028, 0.010), 0.003), vec3f(0.45, 0.46, 0.50), pw, lw);
  acc = lay(acc, sdTrap(bq - vec2f(0.0, -0.370), 0.026, 0.017, 0.019), cyl(vec3f(0.44, 0.45, 0.49), bq.x / 0.026, pw / 0.026), pw, lw);
  // aletas: o foguete fica de pé nelas e no bocal
  let fx = ax - 0.150;
  let fin = max(max(-fx, fx - 0.052), max(-0.50 - q.y, (q.y + 0.27 + fx * 2.6) * 0.36));
  acc = lay(acc, fin - 0.002, cyl(vec3f(0.80, 0.25, 0.22), fx / 0.052 * 2.0 - 1.0, pw / 0.026), pw, lw);
  let bd = min(sdBox(bq - vec2f(0.0, -0.25), vec2f(0.031, 0.10), 0.004), sdTrap(bq - vec2f(0.0, -0.118), 0.031, 0.006, 0.034) - 0.002);
  let z = (q.y + 0.7 * bq.x) * 15.0;
  let ez = 15.0 * 1.25 * pw;
  let stripe = sst(0.25 - ez, 0.25 + ez, abs(fract(z) - 0.5));
  var bc = mix(vec3f(0.96, 0.94, 0.89), vec3f(0.80, 0.25, 0.22), stripe);
  bc = cyl(bc, bq.x / 0.031, pw / 0.031);
  acc = lay(acc, bd, bc, pw, lw);
  // bocal principal
  acc = lay(acc, sdBox(q - vec2f(0.0, -0.392), vec2f(0.040, 0.012), 0.003), vec3f(0.30, 0.30, 0.34), pw, lw);
  acc = lay(acc, sdTrap(q - vec2f(0.0, -0.443), 0.068, 0.042, 0.054), cyl(vec3f(0.93, 0.56, 0.20), q.x / 0.068, pw / 0.068), pw, lw);
  // tanque
  let td = sdBox(q - vec2f(0.0, -0.18), vec2f(0.088, 0.21), 0.018);
  var tc = vec3f(0.80, 0.25, 0.22);
  tc = mix(tc, vec3f(0.96, 0.94, 0.89), sst(-0.245 - pw, -0.245 + pw, q.y) * sst(-0.125 + pw, -0.125 - pw, q.y));
  tc = cyl(tc, q.x / 0.088, pw / 0.088);
  acc = lay(acc, td, tc, pw, lw);
  acc = inkLine(acc, min(abs(q.y + 0.245), abs(q.y + 0.125)), pw, lw * 0.8, cov(td + lw, pw));
  // anéis e rebites
  let rx = q.x - clamp(round((q.x - 0.02) / 0.04) * 0.04 + 0.02, -0.06, 0.06);
  for (var k = 0; k < 2; k++) {
    let ry = select(0.012, -0.372, k == 0);
    acc = lay(acc, sdBox(q - vec2f(0.0, ry), vec2f(0.094, 0.013), 0.005), cyl(vec3f(0.64, 0.65, 0.69), q.x / 0.094, pw / 0.094), pw, lw);
    acc = lay(acc, length(vec2f(rx, q.y - ry)) - 0.0042, vec3f(0.40, 0.41, 0.45), pw, 0.0);
  }
  // barril de madeira
  var wc = vec3f(0.66, 0.45, 0.28);
  wc *= 0.93 + 0.12 * vn(vec2f(th * 14.0, q.y * 30.0));
  let pl = abs(fract(th / 0.42 + 0.5) - 0.5) * 0.42;
  wc = mix(wc, vec3f(0.40, 0.26, 0.16), (1.0 - sst(0.5 * thw, 1.6 * thw + 0.004, pl)) * 0.8);
  wc = cyl(wc, q.x / bhw, pw / bhw);
  acc = lay(acc, max(abs(q.x) - bhw, abs(by) - 0.098) - 0.003, wc, pw, lw);
  for (var k = 0; k < 2; k++) {
    let hy = 0.125 + select(0.082, -0.082, k == 0);
    acc = lay(acc, sdBox(q - vec2f(0.0, hy), vec2f(0.089, 0.0095), 0.004), cyl(vec3f(0.37, 0.38, 0.43), q.x / 0.089, pw / 0.089), pw, lw);
  }
  // escotilha com a capivara
  let pc = vec2f(0.0, 0.125);
  let pd = length(q - pc);
  acc = lay(acc, pd - 0.066, cyl(vec3f(0.75, 0.76, 0.80), q.x / 0.066, pw / 0.066), pw, lw);
  let gr = 0.054;
  let vq = (q - pc) / gr;
  let pwv = pw / gr;
  let lwv = lw / gr;
  var g = mix(vec3f(0.80, 0.90, 0.93), vec3f(0.56, 0.73, 0.80), sst(-0.9, 0.9, -vq.y + 0.3 * vq.x));
  // capivara de perfil para a direita: cabeça comprida enchendo a escotilha, focinho rombudo,
  // narina grande, olho entediado meio fechado e os dois dentões
  let fur = vec3f(0.63, 0.42, 0.27);
  let wht = vec3f(0.99, 0.98, 0.93);
  let lwc = max(lwv, 0.09);
  let rfl = cov(abs(length(vq) - 0.80) - 0.06, pwv) * sst(0.1, 0.5, vq.y - vq.x) * 0.5;
  g = mix(g, vec3f(1.0), rfl);
  g = layc(g, sdEll(vq - vec2f(-0.44, 0.52), vec2f(0.17, 0.15)), fur * 0.74, pwv, lwc);
  g = layc(g, sdBox(vq - vec2f(0.46, -0.50), vec2f(0.085, 0.12), 0.025), wht, pwv, lwc);
  g = layc(g, sdBox(vq - vec2f(0.65, -0.50), vec2f(0.085, 0.12), 0.025), wht, pwv, lwc);
  let head = smin(sdBox(vq - vec2f(-0.22, 0.0), vec2f(0.64, 0.45), 0.37), sdBox(vq - vec2f(0.40, -0.12), vec2f(0.46, 0.32), 0.28), 0.12);
  g = layc(g, head, fur, pwv, lwc);
  g = mix(g, fur * 0.78, cov(sdBox(vq - vec2f(0.68, -0.14), vec2f(0.22, 0.27), 0.21), pwv) * cov(head + lwc, pwv));
  g = mix(g, INK, cov(sdEll(vq - vec2f(0.77, 0.05), vec2f(0.085, 0.06)), pwv));
  let ec = vec2f(0.05, 0.19);
  let ed = length((vq - ec) * vec2f(1.0, 1.1)) - 0.17;
  g = layc(g, ed, wht, pwv, lwc);
  g = mix(g, INK, cov(length(vq - vec2f(0.10, 0.12)) - 0.085, pwv) * cov(ed, pwv));
  g = layc(g, max(ed, -(vq.y - (ec.y - 0.01 - 0.12 * (vq.x - ec.x)))), fur * 0.86, pwv, lwc);
  g = mix(g, INK, cov(abs(vq.y - (ec.y - 0.01 - 0.12 * (vq.x - ec.x))) - lwc * 0.75, pwv) * cov(ed - lwc * 0.5, pwv));
  acc = vec4f(mix(acc.rgb, g * acc.a, cov(pd - gr, pw)), acc.a);
  acc = inkLine(acc, pd - gr, pw, lw, 1.0);
  // base do cone e cone de trânsito
  acc = lay(acc, sdBox(q - vec2f(0.0, 0.236), vec2f(0.092, 0.014), 0.004), cyl(vec3f(0.28, 0.28, 0.32), q.x / 0.092, pw / 0.092), pw, lw);
  let cq = q - vec2f(0.0, 0.372);
  var cc = vec3f(0.95, 0.52, 0.17);
  let s1 = sst(0.300 - pw, 0.300 + pw, q.y) * sst(0.338 + pw, 0.338 - pw, q.y);
  let s2 = sst(0.398 - pw, 0.398 + pw, q.y) * sst(0.428 + pw, 0.428 - pw, q.y);
  cc = mix(cc, vec3f(0.97, 0.95, 0.90), max(s1, s2));
  let chw = mix(0.071, 0.011, clamp((cq.y + 0.122) / 0.244, 0.0, 1.0));
  cc = cyl(cc, q.x / chw, pw / chw);
  acc = lay(acc, sdTrap(cq, 0.071, 0.011, 0.122) - 0.003, cc, pw, lw);
  return acc;
}
`;

  const OUT = /* wgsl */ `
@group(1) @binding(0) var hdr: texture_2d<f32>;
fn streaks(p: vec2f, sp: f32, px: f32) -> vec3f {
  let cw = 0.021;
  let id = i32(floor(p.x / cw));
  let r = h2(vec2i(id, 7));
  if (r < 0.86) { return vec3f(0.0); }
  let x = (fract(p.x / cw) - 0.5) * cw - (h2(vec2i(id, 9)) - 0.5) * cw * 0.6;
  let len = 0.05 + 0.10 * h2(vec2i(id, 3));
  let s = fract((p.y + 0.5) * 0.45 + U.d.x * (0.8 + r) + h2(vec2i(id, 5)));
  let seg = sst(0.0, 0.03, s) * sst(len, len * 0.4, s);
  let ln = cov(abs(x) - 0.55 * px, px);
  return vec3f(0.78, 0.80, 0.92) * ln * seg * sp * 0.22;
}
@fragment fn fsOut(@builtin(position) fc: vec4f) -> @location(0) vec4f {
  var c = textureLoad(hdr, vec2i(fc.xy), 0).rgb;
  let p = scr(fc.xy);
  let px = 1.0 / U.res.y;
  // perto do foguete a nuvem da frente afina pela forma (com borda), sem cortar a cabine
  let fg = cloud(p, 60.0, 4.0, 18.5, 0.85, 11.0, 0.16 * sst(0.38, 0.06, abs(p.x - U.rk.x)));
  c = mix(c, fg.rgb, fg.a);
  if (U.c.x > 0.01) { c += streaks(p, U.c.x, px); }
  // papel: grão parado na tela, como tinta sobre folha
  let gq = mat2x2f(0.866, 0.5, -0.5, 0.866) * fc.xy;
  let g = 0.6 * fbm(gq * vec2f(0.20, 0.13), 2) + 0.4 * fbm(gq * 0.018 + vec2f(9.0, 3.0), 3);
  c *= 0.955 + 0.075 * g;
  c *= mix(1.0, 0.88, sst(0.55, 1.1, length(p * vec2f(0.85, 1.2))));
  let ip = vec2i(fc.xy);
  c += (h2(ip) + h2(ip + vec2i(1013, 7)) - 1.0) / 255.0;
  return vec4f(c, 1.0);
}
`;

  /* ======================================================== estado */
  // estado quente num Float64Array: escrever número em campo de objeto ou variável de closure pode alocar
  const V = new Float64Array(48);
  const dt_ = 40, cam_ = 41; // passo do quadro e câmera da fumaça (evita argumentos em número)
  const time_ = 0, last_ = 1, t_ = 2, tPrev_ = 3, vt_ = 4, tScroll_ = 5, x_ = 6, vx_ = 7, ang_ = 8, xKey_ = 9, home_ = 10, homeLayout_ = 11, scale0_ = 12, scale_ = 13, ry_ = 14, padTop0_ = 15, padX_ = 16, eng_ = 17, turbo_ = 18, keyL_ = 19, keyR_ = 20, keyT_ = 21, mouseT_ = 22, mx_ = 23, mouseAt_ = 24, mode_ = 25, flight_ = 26, done_ = 27, streak_ = 28, aspect_ = 29, w_ = 30, h_ = 31, resized_ = 32, moonX0_ = 33, moonY0_ = 34, moonR0_ = 35, moonX1_ = 36, moonR1_ = 37, earthX1_ = 38, lastKey_ = 39;
  V[time_] = 0; V[last_] = -1; V[t_] = 0; V[tPrev_] = 0; V[vt_] = 0; V[tScroll_] = 0; V[x_] = 0.34; V[vx_] = 0; V[ang_] = 0; V[xKey_] = 0; V[home_] = 0.34; V[homeLayout_] = 0.34; V[scale0_] = 0.56; V[scale_] = 0.56; V[ry_] = 0; V[padTop0_] = -0.30; V[padX_] = 0.34; V[eng_] = 0; V[turbo_] = 0; V[keyL_] = 0; V[keyR_] = 0; V[keyT_] = 0; V[mouseT_] = 0; V[mx_] = 0.5; V[mouseAt_] = -100; V[mode_] = 0; V[flight_] = 0; V[done_] = 0; V[streak_] = 0; V[aspect_] = 16 / 9; V[w_] = 0; V[h_] = 0; V[resized_] = 1; V[moonX0_] = -0.5; V[moonY0_] = 0.2; V[moonR0_] = 0.16; V[moonX1_] = 0.22; V[moonR1_] = 0.8; V[earthX1_] = -0.55; V[lastKey_] = -999999;

  const UF = new Float32Array(24);
  const NP = 256;
  const PD = new Float32Array(NP * 8);
  const PX = new Float32Array(NP), PY = new Float32Array(NP), PVX = new Float32Array(NP), PVY = new Float32Array(NP);
  const PS0 = new Float32Array(NP), PS1 = new Float32Array(NP), PL = new Float32Array(NP), PA = new Float32Array(NP);
  const PA0 = new Float32Array(NP), PSD = new Float32Array(NP);
  PL.fill(1); PA.fill(2);
  let pHead = 0;
  const EM = new Float64Array(3); // acumuladores de emissão

  const RS = new Int32Array(1); RS[0] = 20261126; // semente fora da faixa Smi: guardada em vetor
  function rnd() {
    const sd = (RS[0] + 0x6D2B79F5) | 0; RS[0] = sd;
    let r = Math.imul(sd ^ (sd >>> 15), 1 | sd);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 2) & 0x3FFFFFFF;
  }
  const R30 = 1 / 1073741824;
  function sstep(a, b, x) { let k = (x - a) / (b - a); k = k < 0 ? 0 : k > 1 ? 1 : k; return k * k * (3 - 2 * k); }
  function clamp(x, a, b) { return x < a ? a : x > b ? b : x; }

  /* roteiro do voo de 60 s: tempo -> progresso, Hermite monotônico */
  const KS = new Float64Array([0, 1.6, 8, 20, 31, 46, 60]);
  const KT = new Float64Array([0, 0, 0.075, 0.32, 0.47, 0.76, 1.0]);
  const KM = new Float64Array(7);
  (function () {
    const n = 7, dl = new Float32Array(n - 1);
    for (let i = 0; i < n - 1; i++) dl[i] = (KT[i + 1] - KT[i]) / (KS[i + 1] - KS[i]);
    KM[0] = dl[0]; KM[n - 1] = dl[n - 2];
    for (let i = 1; i < n - 1; i++) KM[i] = dl[i - 1] * dl[i] <= 0 ? 0 : 2 / (1 / dl[i - 1] + 1 / dl[i]);
  })();
  // curva do roteiro tabelada a cada 10 ms (consulta no quadro sem desvio nem alocação)
  const TT = new Float64Array(6001);
  for (let k = 0; k <= 6000; k++) {
    const s = k / 100;
    if (s <= KS[0]) { TT[k] = 0; continue; }
    if (s >= KS[6]) { TT[k] = 1; continue; }
    let i = 0;
    while (s > KS[i + 1]) i++;
    const h = KS[i + 1] - KS[i], u = (s - KS[i]) / h, u2 = u * u, u3 = u2 * u;
    TT[k] = (2 * u3 - 3 * u2 + 1) * KT[i] + (u3 - 2 * u2 + u) * h * KM[i] + (-2 * u3 + 3 * u2) * KT[i + 1] + (u3 - u2) * h * KM[i + 1];
  }
  const TW = new Float64Array([9, 12.5, 24, 27.5, 38, 41.5, 50, 54]);
  function scriptTurbo(s) {
    for (let i = 0; i < 8; i += 2) if (s > TW[i] && s < TW[i + 1]) return 1;
    return 0;
  }
  const KMAX = 384400 / (Math.exp(16) - 1);

  /* ======================================================== partículas */
  const EA = new Float64Array(8); // argumentos de emit: x, y, vx, vy, s0, s1, vida, alfa
  function emit() {
    const i = pHead; pHead = (pHead + 1) % NP;
    PX[i] = EA[0]; PY[i] = EA[1]; PVX[i] = EA[2]; PVY[i] = EA[3]; PS0[i] = EA[4]; PS1[i] = EA[5];
    PL[i] = EA[6]; PA[i] = 0; PA0[i] = EA[7]; PSD[i] = rnd() * R30;
  }
  function particles() {
    const dt = V[dt_], camS = V[cam_];
    const t = V[t_], sc = V[scale_], k = sc / 0.56;
    const fadeAlt = 1 - sstep(0.24, 0.40, t);
    const rise = sstep(0, 0.035, t);
    const sn = Math.sin(V[ang_]), cs = Math.cos(V[ang_]);
    const L = (0.21 + 0.17 * V[turbo_]) * V[eng_];
    if (V[eng_] > 0.2 && rise < 0.85) {
      EM[0] += dt * 75 * V[eng_] * (1 - rise);
      while (EM[0] >= 1) {
        EM[0] -= 1;
        const dir = (rnd() * R30) < 0.5 ? -1 : 1;
        EA[0] = V[padX_] + dir * (rnd() * R30) * 0.12 * sc; EA[1] = V[padTop0_] - t * 11 - 0.01 + (rnd() * R30) * 0.03 + camS; EA[2] = dir * (0.12 + (rnd() * R30) * 0.32); EA[3] = 0.015 + (rnd() * R30) * 0.06; EA[4] = 0.04 * k; EA[5] = (0.13 + (rnd() * R30) * 0.08) * k; EA[6] = 2.4 + (rnd() * R30) * 1.2; EA[7] = 0.78; emit();
      }
    } else EM[0] = 0;
    if (V[eng_] > 0.2 && rise > 0.04 && fadeAlt > 0.01) {
      EM[1] += dt * (24 + 34 * V[turbo_]);
      const tx = V[x_] + sn * (0.5 + L * 0.7) * sc, ty = V[ry_] - cs * (0.5 + L * 0.7) * sc;
      while (EM[1] >= 1) {
        EM[1] -= 1;
        EA[0] = tx + ((rnd() * R30) - 0.5) * 0.02 * sc; EA[1] = ty + camS; EA[2] = ((rnd() * R30) - 0.5) * 0.07 + sn * 0.12; EA[3] = -0.08 - (rnd() * R30) * 0.06; EA[4] = 0.028 * k; EA[5] = (0.09 + (rnd() * R30) * 0.05) * k; EA[6] = 1.3 + (rnd() * R30) * 0.9; EA[7] = 0.55 * fadeAlt; emit();
      }
      if (V[turbo_] > 0.3) {
        EM[2] += dt * 26 * V[turbo_];
        while (EM[2] >= 1) {
          EM[2] -= 1;
          const side = (rnd() * R30) < 0.5 ? -0.122 : 0.122;
          const bx = V[x_] + (cs * side + sn * 0.52) * sc, by = V[ry_] + (sn * side - cs * 0.52) * sc;
          EA[0] = bx; EA[1] = by + camS; EA[2] = side * 0.4 + ((rnd() * R30) - 0.5) * 0.05; EA[3] = -0.1; EA[4] = 0.016 * k; EA[5] = 0.06 * k; EA[6] = 0.9 + (rnd() * R30) * 0.5; EA[7] = 0.5 * fadeAlt; emit();
        }
      } else EM[2] = 0;
    } else EM[1] = 0;
    for (let i = 0; i < NP; i++) {
      const o = i * 8;
      if (PA[i] >= PL[i]) { PD[o + 3] = 0; continue; }
      const a = PA[i] + dt; PA[i] = a;
      const u = a / PL[i];
      PX[i] += PVX[i] * dt; PY[i] += PVY[i] * dt;
      const dmp = 1 - 1.3 * dt; PVX[i] *= dmp; PVY[i] *= 1 - 0.5 * dt;
      const sy = PY[i] - camS;
      const sz = PS0[i] + (PS1[i] - PS0[i]) * (1 - (1 - u) * (1 - u));
      let al = PA0[i] * Math.pow(1 - u, 1.5) * (a * 7 < 1 ? a * 7 : 1);
      if (sy < -0.5 - sz || sy > 0.5 + sz || u >= 1) al = 0;
      PD[o] = PX[i]; PD[o + 1] = sy; PD[o + 2] = sz; PD[o + 3] = al;
      PD[o + 4] = PSD[i]; PD[o + 5] = u; PD[o + 6] = sstep(0.18, 0.38, V[t_]); PD[o + 7] = 0;
    }
  }
  function resetParticles() {
    PA.fill(2); PL.fill(1); EM.fill(0); pHead = 0;
    for (let i = 0; i < NP * 8; i++) PD[i] = 0;
  }

  /* ======================================================== simulação */
  function step() {
    const dt = V[dt_];
    V[time_] += dt;
    const prev = V[t_];
    if (V[mode_] === 2) {
      V[flight_] += dt;
      const s = V[flight_] * 100;
      const i = s <= 0 ? 0 : s >= 5999 ? 5999 : s | 0;
      const f = s <= 0 ? 0 : s >= 6000 ? 1 : s - i;
      V[t_] = TT[i] + (TT[i + 1] - TT[i]) * f;
    } else if (V[mode_] === 1) {
      if (!V[done_]) {
        const turboIn = V[keyT_] || V[mouseT_];
        V[t_] += dt * (1 / 80) * (1 + 1.6 * V[turbo_]) * (0.35 + 0.65 * sstep(0, 0.02, V[t_]));
        if (turboIn && V[t_] < 0.004) V[t_] += dt * 0.01;
        if (V[t_] >= 1) { V[t_] = 1; V[done_] = 1; body.classList.add('chegou'); }
      }
    } else {
      V[t_] += (V[tScroll_] - V[t_]) * (1 - Math.exp(-dt * 3.2));
      if (Math.abs(V[tScroll_] - V[t_]) < 1e-5) V[t_] = V[tScroll_];
    }
    const vt = dt > 0 ? (V[t_] - prev) / dt : 0;
    V[vt_] += (vt - V[vt_]) * (1 - Math.exp(-dt * 6));
    const t = V[t_];
    const rise = sstep(0, 0.035, t);

    // casa do foguete (desloca para o centro ao pilotar)
    const homeT = V[mode_] === 0 ? V[homeLayout_] : (V[mode_] === 2 ? V[homeLayout_] * 0.55 : 0);
    V[home_] += (homeT - V[home_]) * (1 - Math.exp(-dt * 2.5));
    const xmax = 0.5 * V[aspect_] - 0.2 * V[scale_];
    let xT;
    if (V[mode_] === 1) {
      if (V[keyL_] || V[keyR_]) { V[xKey_] = clamp(V[xKey_] + (V[keyR_] - V[keyL_]) * 0.85 * dt, -xmax, xmax); xT = V[xKey_]; }
      else if (V[time_] - V[mouseAt_] < 2.5) { xT = (V[mx_] - 0.5) * V[aspect_]; V[xKey_] = xT; }
      else xT = V[xKey_];
      xT = V[home_] + (xT - V[home_]) * rise;
    } else if (V[mode_] === 2) {
      const s = V[flight_];
      xT = V[home_] + (s > 3 ? (0.12 * Math.sin(s * 0.42) + 0.045 * Math.sin(s * 1.37 + 1)) * rise : 0);
    } else {
      xT = V[home_] + rise * (V[mx_] - 0.5) * 0.12;
    }
    xT = clamp(xT, -xmax, xmax);
    const kk = 18, cc = 7.6;
    V[vx_] += ((xT - V[x_]) * kk - V[vx_] * cc) * dt;
    V[x_] += V[vx_] * dt;
    const angT = clamp(-V[vx_] * 0.6, -0.33, 0.33) * rise;
    V[ang_] += (angT - V[ang_]) * (1 - Math.exp(-dt * 7));

    // motor e turbo
    const engT = V[mode_] === 0 ? (t > 0.0012 ? 1 : 0) : V[mode_] === 2 ? (V[flight_] > 1.0 ? 1 : 0) : 1;
    V[eng_] += (engT - V[eng_]) * (1 - Math.exp(-dt * 5));
    let tbT;
    if (V[mode_] === 1) tbT = (V[keyT_] || V[mouseT_]) && !V[done_] ? 1 : 0;
    else if (V[mode_] === 2) tbT = scriptTurbo(V[flight_]);
    else tbT = clamp((V[vt_] - 0.05) / 0.12, 0, 1);
    V[turbo_] += (tbT - V[turbo_]) * (1 - Math.exp(-dt * 6));

    V[scale_] = V[scale0_] * (1 - 0.32 * sstep(0.35, 1, t));
    if (rise < 0.002) V[padX_] = V[x_];
    V[ry_] = (V[padTop0_] + 0.5 * V[scale0_] + 0.004) * (1 - rise) + (-0.04) * rise + 0.006 * Math.sin(V[time_] * 1.3) * rise;
    const space = sstep(0.42, 0.56, t);
    V[streak_] = (V[streak_] + dt * (0.12 + Math.abs(V[vt_]) * 5 + V[turbo_] * 0.5) * space) % 1000;
    V[cam_] = t * 12;
    particles();

    if (V[mode_] === 2 && V[flight_] >= 60 && !V[done_]) { V[done_] = 1; finishScript(); }
  }

  /* ======================================================== WebGPU */
  let dev = null, ctx = null, fmt = '', ubuf = null, pbuf = null, hdr = null, hdrView = null;
  let pipeBg = null, pipeSmoke = null, pipeRocket = null, pipeOut = null;
  let bgScene = null, bgU = null, bgT = null, lT = null;
  let qset = null, qres = null;
  let capTex = null, capView = null, capBuf = null, capBpr = 0;
  const RB = 16, rbBuf = [], rbBusy = new Uint8Array(RB), rbDone = [];
  const CMD = [null];
  const clear0 = { r: 0, g: 0, b: 0, a: 1 };
  const passScene = { colorAttachments: [{ view: null, clearValue: clear0, loadOp: 'clear', storeOp: 'store' }] };
  const passOut = { colorAttachments: [{ view: null, clearValue: clear0, loadOp: 'clear', storeOp: 'store' }] };

  const LOGN = 16384;
  const LFT = new Float32Array(LOGN), LCPU = new Float32Array(LOGN), LENC = new Float32Array(LOGN), LGPU = new Float32Array(LOGN);
  let nF = 0, nG = 0, logOn = 0;

  async function init() {
    if (!navigator.gpu) { console.error('sem navigator.gpu'); return fail(); }
    let adapter = null;
    for (let i = 0; i < 4 && !adapter; i++) {
      if (i) await new Promise(function (r) { setTimeout(r, 250 * i); });
      try { adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' }); } catch (e) { adapter = null; }
    }
    if (!adapter) { console.error('sem adaptador'); return fail(); }
    const feats = [];
    if (PERF && adapter.features.has('timestamp-query')) feats.push('timestamp-query');
    dev = await adapter.requestDevice({ requiredFeatures: feats });
    dev.lost.then(function (i) { console.error('GPU perdida:', i.reason, i.message); fail(); });
    ctx = canvas.getContext('webgpu');
    fmt = navigator.gpu.getPreferredCanvasFormat();
    ctx.configure({ device: dev, format: fmt, alphaMode: 'opaque' });
    if (CAP) fmt = 'rgba8unorm'; // captura lê a imagem direto da GPU

    const mScene = dev.createShaderModule({ code: COMMON + SCENE });
    const mOut = dev.createShaderModule({ code: COMMON + OUT });
    for (const m of [mScene, mOut]) {
      const info = await m.getCompilationInfo();
      for (const msg of info.messages) if (msg.type === 'error') console.error('WGSL', msg.lineNum + ':' + msg.linePos, msg.message);
    }
    const VF = GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT;
    const lU = dev.createBindGroupLayout({ entries: [{ binding: 0, visibility: VF, buffer: { type: 'uniform' } }] });
    const lS = dev.createBindGroupLayout({ entries: [
      { binding: 0, visibility: VF, buffer: { type: 'uniform' } },
      { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } }] });
    lT = dev.createBindGroupLayout({ entries: [{ binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'unfilterable-float' } }] });
    ubuf = dev.createBuffer({ size: UF.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    pbuf = dev.createBuffer({ size: PD.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    bgU = dev.createBindGroup({ layout: lU, entries: [{ binding: 0, resource: { buffer: ubuf } }] });
    bgScene = dev.createBindGroup({ layout: lS, entries: [{ binding: 0, resource: { buffer: ubuf } }, { binding: 1, resource: { buffer: pbuf } }] });
    const plS = dev.createPipelineLayout({ bindGroupLayouts: [lS] });
    const plO = dev.createPipelineLayout({ bindGroupLayouts: [lU, lT] });
    const pre = { color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
                  alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' } };
    const HF = 'rgba16float';
    const mk = (layout, mod, vs, fs, format, blend) => dev.createRenderPipelineAsync({
      layout, vertex: { module: mod, entryPoint: vs },
      fragment: { module: mod, entryPoint: fs, targets: [blend ? { format, blend } : { format }] },
      primitive: { topology: 'triangle-list' } });
    [pipeBg, pipeSmoke, pipeRocket, pipeOut] = await Promise.all([
      mk(plS, mScene, 'vsFull', 'fsBg', HF, null),
      mk(plS, mScene, 'vsSmoke', 'fsSmoke', HF, pre),
      mk(plS, mScene, 'vsRocket', 'fsRocket', HF, pre),
      mk(plO, mOut, 'vsFull', 'fsOut', fmt, null)]);

    if (feats.length) {
      qset = dev.createQuerySet({ type: 'timestamp', count: 2 });
      qres = dev.createBuffer({ size: 16, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC });
      for (let i = 0; i < RB; i++) {
        rbBuf.push(dev.createBuffer({ size: 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }));
        rbDone.push(onMapped.bind(null, i));
      }
      passScene.timestampWrites = { querySet: qset, beginningOfPassWriteIndex: 0 };
      passOut.timestampWrites = { querySet: qset, endOfPassWriteIndex: 1 };
    }

    warmup();
    new ResizeObserver(onResize).observe(canvas);
    if (CAP) { body.classList.add('so-cena'); setupCap(); return; }
    if (VOO) { body.classList.add('pilotando', 'so-cena'); V[mode_] = 2; }
    requestAnimationFrame(frame);
  }

  function fail() { body.classList.add('sem-gpu'); }

  /* Aquecimento do JIT: simula os três modos fora da tela antes do primeiro quadro, para o V8
     otimizar step/particles/hud com todos os caminhos já vistos (sem desotimizar no meio do voo,
     quando o código volta a rodar no interpretador e aloca números). O estado é restaurado depois. */
  function warmup() {
    const keep = V.slice(), arrs = [PX, PY, PVX, PVY, PS0, PS1, PL, PA, PA0, PSD, PD], saved = arrs.map(function (a) { return a.slice(); });
    const em = EM.slice(), rs = RS[0], ph = pHead;
    V[aspect_] = 16 / 9; V[w_] = 1920; V[h_] = 1080;
    for (let m = 3; m >= 0; m--) {
      V[mode_] = m > 1 ? 2 : m; V[t_] = 0; V[flight_] = 0; V[done_] = 0; V[time_] = 0;
      for (let i = 0; i < 3500; i++) {
        if (m === 1) { V[keyL_] = (i >> 6) & 1; V[keyR_] = ((i >> 6) + 1) & 1; V[keyT_] = (i >> 7) & 1; V[mouseAt_] = (i & 256) ? V[time_] : -100; if (V[t_] > 0.95) V[t_] = 0.2; }
        if (m === 0) V[tScroll_] = (i % 1700) / 1700;
        V[dt_] = 1 / 60; step();
        if ((i & 7) === 0) hud();
      }
    }
    V.set(keep); arrs.forEach(function (a, i) { a.set(saved[i]); }); EM.set(em); RS[0] = rs; pHead = ph;
    V[lastKey_] = -999999;
  }


  let dpw = 0, dph = 0;
  function onResize(entries) {
    const e = entries[0];
    if (e.devicePixelContentBoxSize) { dpw = e.devicePixelContentBoxSize[0].inlineSize; dph = e.devicePixelContentBoxSize[0].blockSize; }
    else { dpw = Math.round(e.contentRect.width * devicePixelRatio); dph = Math.round(e.contentRect.height * devicePixelRatio); }
    V[resized_] = 1;
    if (CAP) layout();
  }

  function layout() {
    V[resized_] = 0;
    let w = dpw || canvas.clientWidth, h = dph || canvas.clientHeight;
    const maxPx = 2560 * 1440;
    if (w * h > maxPx) { const k = Math.sqrt(maxPx / (w * h)); w = Math.round(w * k); h = Math.round(h * k); }
    w = Math.max(2, w); h = Math.max(2, h);
    canvas.width = w; canvas.height = h;
    V[w_] = w; V[h_] = h; V[aspect_] = w / h;
    const portrait = V[aspect_] < 1;
    V[homeLayout_] = portrait ? 0.5 * V[aspect_] - 0.08 : 0.5 * V[aspect_] * 0.40;
    if (V[mode_] === 0 && V[t_] < 0.01) { V[home_] = V[homeLayout_]; V[x_] = V[home_]; }
    V[scale0_] = portrait ? 0.30 : 0.56;
    V[padTop0_] = portrait ? -0.40 : -0.30;
    V[moonR1_] = portrait ? 0.55 : 0.72;
    V[moonX1_] = portrait ? -0.12 : -0.20 * V[aspect_] / 1.7778;
    V[earthX1_] = -0.5 * V[aspect_] * 0.62;
    // a Lua do início fica atrás do título, como na abertura do jogo
    const h1 = doc.querySelector('.heroi h1');
    const vw = canvas.clientWidth || innerWidth, vh = canvas.clientHeight || innerHeight;
    if (h1 && !CAP) {
      const r = h1.getBoundingClientRect(), top = r.top + scrollY;
      const cx = r.left + r.width * 0.42, cy = top + r.height * 0.66;
      V[moonX0_] = (cx - vw / 2) / vh; V[moonY0_] = (vh / 2 - cy) / vh; V[moonR0_] = clamp(r.height / vh * 0.52, 0.10, 0.26);
    } else {
      V[moonX0_] = portrait ? 0 : -0.5 * V[aspect_] * 0.55; V[moonY0_] = portrait ? 0.26 : 0.17; V[moonR0_] = 0.17;
    }
    hdr && hdr.destroy();
    hdr = dev.createTexture({ size: [w, h], format: 'rgba16float', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
    hdrView = hdr.createView();
    passScene.colorAttachments[0].view = hdrView;
    bgT = dev.createBindGroup({ layout: lT, entries: [{ binding: 0, resource: hdrView }] });
    if (CAP) {
      capTex && capTex.destroy(); capBuf && capBuf.destroy();
      capTex = dev.createTexture({ size: [w, h], format: 'rgba8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
      capView = capTex.createView();
      capBpr = Math.ceil(w * 4 / 256) * 256;
      capBuf = dev.createBuffer({ size: capBpr * h, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    }
    readScroll();
  }

  function render() {
    UF[0] = V[w_]; UF[1] = V[h_]; UF[2] = 1 / V[w_]; UF[3] = 1 / V[h_];
    UF[4] = V[time_]; UF[5] = V[t_]; UF[6] = V[aspect_]; UF[7] = V[vt_];
    UF[8] = V[x_]; UF[9] = V[ry_]; UF[10] = V[scale_]; UF[11] = V[ang_];
    UF[12] = V[eng_]; UF[13] = V[turbo_]; UF[14] = V[padX_]; UF[15] = V[padTop0_] - V[t_] * 11;
    UF[16] = sstep(0.42, 0.56, V[t_]) * clamp(Math.abs(V[vt_]) * 4 + V[turbo_] * 0.8 - 0.05, 0, 1);
    UF[17] = V[moonR1_]; UF[18] = V[earthX1_]; UF[19] = V[moonX1_];
    UF[20] = V[streak_]; UF[21] = V[moonX0_]; UF[22] = V[moonY0_]; UF[23] = V[moonR0_];
    const qu = dev.queue;
    qu.writeBuffer(ubuf, 0, UF);
    qu.writeBuffer(pbuf, 0, PD);
    const enc = dev.createCommandEncoder();
    const p1 = enc.beginRenderPass(passScene);
    p1.setBindGroup(0, bgScene);
    p1.setPipeline(pipeBg); p1.draw(3);
    p1.setPipeline(pipeSmoke); p1.draw(6, NP);
    p1.setPipeline(pipeRocket); p1.draw(6);
    p1.end();
    passOut.colorAttachments[0].view = CAP ? capView : ctx.getCurrentTexture().createView();
    const p2 = enc.beginRenderPass(passOut);
    p2.setPipeline(pipeOut); p2.setBindGroup(0, bgU); p2.setBindGroup(1, bgT); p2.draw(3);
    p2.end();
    let slot = -1;
    if (qset && logOn) {
      for (let i = 0; i < RB; i++) if (!rbBusy[i]) { slot = i; break; }
      enc.resolveQuerySet(qset, 0, 2, qres, 0);
      if (slot >= 0) enc.copyBufferToBuffer(qres, 0, rbBuf[slot], 0, 16);
    }
    CMD[0] = enc.finish();
    qu.submit(CMD);
    CMD[0] = null;
    if (slot >= 0) { rbBusy[slot] = 1; rbBuf[slot].mapAsync(GPUMapMode.READ).then(rbDone[slot]); }
  }

  function onMapped(i) {
    const a = new Uint32Array(rbBuf[i].getMappedRange());
    const ns = (a[3] - a[1]) * 4294967296 + (a[2] - a[0]);
    rbBuf[i].unmap();
    rbBusy[i] = 0;
    if (logOn && nG < LOGN && ns > 0) LGPU[nG++] = ns / 1e6;
  }

  /* ======================================================== HUD sem alocação */
  const DIG = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];
  const kmEl = doc.querySelectorAll('.km i');
  const sepEl = doc.querySelector('.km s');
  const dotEl = doc.querySelector('.ponto');
  const kmText = new Array(6), kmCur = new Int8Array(6), kmVis = new Int8Array(6);
  for (let i = 0; i < 6; i++) { kmText[i] = kmEl[i] ? kmEl[i].firstChild : null; kmCur[i] = 0; kmVis[i] = 1; }
  const sepText = sepEl ? sepEl.firstChild : null;
  let sepCur = 1;
  const ALT = new Array(401);
  for (let i = 0; i <= 400; i++) ALT[i] = 'translateY(' + (-i / 4).toFixed(2) + '%)';
  let altCur = -1;
  function digit(i, d, vis) {
    if (!kmText[i]) return;
    if (kmCur[i] !== d) { kmCur[i] = d; kmText[i].nodeValue = DIG[d]; }
    if (kmVis[i] !== vis) { kmVis[i] = vis; kmEl[i].style.visibility = vis ? 'visible' : 'hidden'; }
  }
  function hud() {
    const km = KMAX * (Math.exp(16 * V[t_]) - 1);
    let key;
    if (km < 1000) {
      const v = Math.round(km * 100);
      key = v;
      if (key !== V[lastKey_]) {
        const ip = (v / 100) | 0, dc = v % 100;
        digit(0, (ip / 100) | 0, ip >= 100 ? 1 : 0); digit(1, ((ip / 10) | 0) % 10, ip >= 10 ? 1 : 0); digit(2, ip % 10, 1);
        digit(3, (dc / 10) | 0, 1); digit(4, dc % 10, 1); digit(5, 0, 0);
        if (sepCur !== 1 && sepText) { sepCur = 1; sepText.nodeValue = ','; }
      }
    } else {
      const v = Math.round(km);
      key = -v - 1;
      if (key !== V[lastKey_]) {
        const th = (v / 1000) | 0, r = v % 1000;
        digit(0, (th / 100) | 0, th >= 100 ? 1 : 0); digit(1, ((th / 10) | 0) % 10, th >= 10 ? 1 : 0); digit(2, th % 10, 1);
        digit(3, (r / 100) | 0, 1); digit(4, ((r / 10) | 0) % 10, 1); digit(5, r % 10, 1);
        if (sepCur !== 2 && sepText) { sepCur = 2; sepText.nodeValue = '.'; }
      }
    }
    V[lastKey_] = key;
    const ai = Math.round(clamp(V[t_], 0, 1) * 400);
    if (ai !== altCur && dotEl) { altCur = ai; dotEl.style.transform = ALT[ai]; }
  }

  /* ======================================================== laço */
  function frame(now) {
    requestAnimationFrame(frame);
    const c0 = logOn ? performance.now() : 0;
    if (V[last_] < 0) V[last_] = now;
    let dt = (now - V[last_]) * 0.001;
    V[last_] = now;
    if (dt > 0.1) dt = 0.1; else if (dt < 0) dt = 0;
    if (V[resized_]) layout();
    if (VOO && warm < 40) { warm++; dt = 0; if (warm === 40) { logOn = PERF ? 1 : 0; } }
    V[dt_] = dt;
    step();
    hud();
    const c1 = logOn ? performance.now() : 0;
    render();
    if (logOn && nF < LOGN) { LFT[nF] = dt * 1000; LCPU[nF] = c1 - c0; LENC[nF] = performance.now() - c1; nF++; }
  }
  let warm = 0;

  function stats(arr, n, skip) {
    const v = Array.from(arr.subarray(skip, n)).sort((a, b) => a - b);
    const sum = v.reduce((a, b) => a + b, 0);
    const q = (p) => v[Math.min(v.length - 1, Math.floor(p * (v.length - 1)))];
    return { n: v.length, media: sum / v.length, p50: q(0.5), p99: q(0.99), max: v[v.length - 1] };
  }
  function finishScript() {
    if (!PERF) { doc.title = 'FIM'; return; }
    logOn = 0;
    setTimeout(() => {
      const r = {
        resolucao: V[w_] + 'x' + V[h_],
        quadros: nF,
        intervalo: stats(LFT, nF, 1),
        cpu: stats(LCPU, nF, 1),
        enc: stats(LENC, nF, 1),

        gpu: nG ? stats(LGPU, nG, 1) : null,
        acima16_7: Array.from(LFT.subarray(1, nF)).filter((x) => x > 16.7).length,
        gpuAcima11: nG ? Array.from(LGPU.subarray(1, nG)).filter((x) => x > 11).length : null,
        gpuSerie: nG ? Array.from(LGPU.subarray(0, nG)) : [],
        intervaloSerie: Array.from(LFT.subarray(0, nF)),
      };
      window.__perf = r;
      doc.title = 'FIM';
    }, 400);
  }

  /* ======================================================== captura determinística */
  function setupCap() {
    V[mode_] = 2;
    window.__seek = function (sec) {
      layout();
      V[time_] = 0; V[t_] = 0; V[vt_] = 0; V[flight_] = 0; V[done_] = 0; V[eng_] = 0; V[turbo_] = 0;
      V[home_] = V[homeLayout_] * 0.55; V[x_] = V[home_]; V[vx_] = 0; V[ang_] = 0; V[streak_] = 0; RS[0] = 20261126;
      resetParticles();
      const n = Math.round(sec * 60);
      for (let i = 0; i < n; i++) { V[dt_] = 1 / 60; step(); }
      render();
      return dev.queue.onSubmittedWorkDone();
    };
    window.__advance = function (n) {
      for (let i = 0; i < n; i++) { V[dt_] = 1 / 60; step(); }
      render();
      return dev.queue.onSubmittedWorkDone();
    };
    window.__grab = async function () {
      const enc = dev.createCommandEncoder();
      enc.copyTextureToBuffer({ texture: capTex }, { buffer: capBuf, bytesPerRow: capBpr }, [V[w_], V[h_]]);
      dev.queue.submit([enc.finish()]);
      await capBuf.mapAsync(GPUMapMode.READ);
      const src = new Uint8Array(capBuf.getMappedRange());
      const img = new ImageData(V[w_], V[h_]);
      for (let y = 0; y < V[h_]; y++) img.data.set(src.subarray(y * capBpr, y * capBpr + V[w_] * 4), y * V[w_] * 4);
      capBuf.unmap();
      const c2 = doc.createElement('canvas'); c2.width = V[w_]; c2.height = V[h_];
      c2.getContext('2d').putImageData(img, 0, 0);
      return c2.toDataURL('image/png');
    };
    // página inteira com textos: a cena vira o fundo da página para o print
    window.__ui = async function (t) {
      body.classList.remove('so-cena');
      const max = doc.documentElement.scrollHeight - innerHeight;
      scrollTo({ top: max * t, behavior: 'instant' });
      V[mode_] = 0; layout(); V[tScroll_] = t; V[t_] = t; V[home_] = V[homeLayout_]; V[x_] = V[home_]; V[vx_] = 0; V[ang_] = 0;
      resetParticles(); RS[0] = 20261126;
      for (let i = 0; i < 150; i++) { V[tScroll_] = t; V[dt_] = 1 / 60; step(); }
      render(); hud();
      await dev.queue.onSubmittedWorkDone();
      const url = await window.__grab();
      canvas.style.visibility = 'hidden';
      doc.documentElement.style.background = 'url(' + url + ') 0 0 / 100% 100% no-repeat fixed';
      body.style.background = 'transparent';
    };
    window.__pronto = true;
  }

  /* ======================================================== entrada */
  function readScroll() {
    const max = doc.documentElement.scrollHeight - innerHeight;
    V[tScroll_] = max > 0 ? clamp(scrollY / max, 0, 1) : 0;
  }
  addEventListener('scroll', readScroll, { passive: true });
  addEventListener('pointermove', function (e) { V[mx_] = e.clientX / innerWidth; V[mouseAt_] = V[time_]; }, { passive: true });
  addEventListener('pointerdown', function (e) {
    if (V[mode_] === 1 && e.button === 0 && !(e.target.closest && e.target.closest('button,a'))) V[mouseT_] = 1;
  });
  addEventListener('pointerup', function () { V[mouseT_] = 0; });
  addEventListener('blur', function () { V[keyL_] = V[keyR_] = V[keyT_] = V[mouseT_] = 0; });
  function key(e, v) {
    const k = e.code;
    if (k === 'KeyA' || k === 'ArrowLeft') V[keyL_] = v;
    else if (k === 'KeyD' || k === 'ArrowRight') V[keyR_] = v;
    else if (k === 'KeyW' || k === 'ArrowUp' || k === 'Space') V[keyT_] = v;
    else if (k === 'Escape' && v && V[mode_] === 1) { leave(); return; }
    else return;
    if (V[mode_] === 1) e.preventDefault();
  }
  addEventListener('keydown', function (e) { key(e, 1); });
  addEventListener('keyup', function (e) { key(e, 0); });

  function pilot() {
    if (!dev) return;
    body.classList.remove('chegou');
    body.classList.add('pilotando');
    if (V[mode_] !== 1 && V[t_] > 0.97) V[t_] = 0;
    if (V[done_]) V[t_] = 0;
    V[done_] = 0; V[mode_] = 1; V[xKey_] = V[x_];
    if (V[t_] < 0.001) resetParticles();
    const b = doc.querySelector('.voo-hud button');
    b && b.focus({ preventScroll: true });
  }
  function leave() {
    V[mode_] = 0; V[done_] = 0; V[keyT_] = V[mouseT_] = 0;
    body.classList.remove('pilotando', 'chegou');
    readScroll();
  }
  doc.querySelectorAll('[data-pilotar]').forEach(function (b) { b.addEventListener('click', pilot); });
  doc.querySelectorAll('[data-sair]').forEach(function (b) { b.addEventListener('click', leave); });

  init().catch(function (e) { console.error(e); fail(); });
})();
