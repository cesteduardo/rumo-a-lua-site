// Verificação da cena: poses fixas, quadros seguidos, voo de 60 s com tempo de GPU e alocação de JS.
// Uso: node verificacao/medir.mjs <poses|filme|perf|alloc|pagina|erros> [pasta-saida]
// Precisa do Chrome for Testing do Playwright e do playwright-core (caminhos abaixo, ajuste se mudar).
import { chromium } from '/home/eduardo/.local/lib/node/lib/node_modules/openclaw/node_modules/playwright-core/index.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const EXE = process.env.CHROME || '/home/eduardo/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome';
const raiz = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pagina = process.env.PAGINA || resolve(raiz, 'index.html');
const modo = process.argv[2] || 'erros';
const saida = resolve(process.argv[3] || resolve(raiz, 'verificacao/saida'));
mkdirSync(saida, { recursive: true });

const W = +(process.env.LARGURA || 1920), H = +(process.env.ALTURA || 1080);
const ARGS = ['--headless=new', '--enable-unsafe-webgpu', '--enable-features=Vulkan,WebGPUDeveloperFeatures',
  '--use-angle=vulkan', '--ignore-gpu-blocklist', '--disable-vulkan-surface',
  '--enable-webgpu-developer-features'];

async function abrir(query) {
  const b = await chromium.launch({ executablePath: EXE, headless: true, args: ARGS,
    ignoreDefaultArgs: ['--disable-gpu', '--use-angle=swiftshader-webgl', '--enable-unsafe-swiftshader', '--headless'] });
  const ctx = await b.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
  const p = await ctx.newPage();
  const erros = [];
  p.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') erros.push(m.type() + ': ' + m.text()); });
  p.on('pageerror', (e) => erros.push('pageerror: ' + e.message));
  await p.goto('file://' + pagina + query);
  return { b, p, erros };
}

// o Chrome headless não compõe canvas WebGPU no print: a página lê a imagem direto da GPU
async function gravar(p, arq) {
  const url = await p.evaluate(() => window.__grab());
  writeFileSync(arq, Buffer.from(url.slice(url.indexOf(',') + 1), 'base64'));
}

// poses = segundos do voo roteirizado
const POSES = [
  ['1-quintal', 0.8],
  ['2-decolagem', 5.5],
  ['3-nuvens', 13],
  ['4-karman', 28],
  ['5-orbita', 44],
  ['6-lua', 59],
];

if (modo === 'erros' || modo === 'poses') {
  const { b, p, erros } = await abrir('?cap');
  const ok = await p.waitForFunction(() => window.__pronto === true, null, { timeout: 30000 }).then(() => true, () => false);
  if (!ok) { await p.waitForTimeout(500); console.log(erros.join('\n')); await b.close(); process.exit(1); }
  const info = await p.evaluate(async () => {
    const a = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    return a.info.vendor + '/' + a.info.architecture;
  });
  console.log('adaptador:', info);
  const lista = modo === 'erros' ? [POSES[0], POSES[3]] : POSES;
  for (const [nome, s] of lista) {
    await p.evaluate((x) => window.__seek(x), s);
    await gravar(p, resolve(saida, nome + '.png'));
    console.log('pose', nome);
  }
  console.log(erros.join('\n') || 'sem erros no console');
  await b.close();
}

if (modo === 'filme') {
  // trechos de 1,5 s a 60 fps, quadro a quadro, para achar cintilação e serrilhado em movimento
  const { b, p, erros } = await abrir('?cap');
  await p.waitForFunction(() => window.__pronto === true, null, { timeout: 30000 });
  const trechos = [['a', 4.0], ['b', 12.0], ['c', 26.0], ['d', 42.0], ['e', 57.0]];
  for (const [nome, s] of trechos) {
    await p.evaluate((x) => window.__seek(x), s);
    for (let i = 0; i < 90; i++) {
      if (i) await p.evaluate(() => window.__advance(1));
      await gravar(p, resolve(saida, `f-${nome}-${String(i).padStart(3, '0')}.png`));
    }
    console.log('trecho', nome);
  }
  console.log(erros.join('\n') || 'sem erros');
  await b.close();
}

if (modo === 'perf') {
  const { b, p, erros } = await abrir('?voo&perf');
  await p.waitForFunction(() => document.title === 'FIM', null, { timeout: 120000 });
  const r = await p.evaluate(() => window.__perf);
  writeFileSync(resolve(saida, 'perf.json'), JSON.stringify(r));
  const f = (o) => o ? `média ${o.media.toFixed(2)} ms, p50 ${o.p50.toFixed(2)}, p99 ${o.p99.toFixed(2)}, máx ${o.max.toFixed(2)} (n=${o.n})` : 'sem dados';
  console.log('resolução', r.resolucao, 'quadros', r.quadros);
  console.log('GPU      ', f(r.gpu));
  console.log('intervalo', f(r.intervalo));
  console.log('CPU (JS) ', f(r.cpu));
  console.log('WebGPU JS', f(r.enc));
  console.log('intervalos > 16,7 ms:', r.acima16_7, ' GPU > 11 ms:', r.gpuAcima11);
  console.log(erros.join('\n') || 'sem erros');
  await b.close();
}

if (modo === 'alloc') {
  // perfil de alocação por amostragem durante o voo, incluindo objetos já recolhidos
  const { b, p, erros } = await abrir('?voo');
  const cdp = await p.context().newCDPSession(p);
  await p.waitForTimeout(4000);
  await cdp.send('HeapProfiler.enable');
  await cdp.send('HeapProfiler.collectGarbage');
  await cdp.send('HeapProfiler.startSampling', { samplingInterval: 256, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true });
  const seg = 20;
  await p.waitForTimeout(seg * 1000);
  const { profile } = await cdp.send('HeapProfiler.stopSampling');
  const porFuncao = new Map();
  const andar = (n, pilha) => {
    const nome = (n.callFrame.functionName || '(anônima)') + ' ' + (n.callFrame.url.split('/').pop() || '') + ':' + n.callFrame.lineNumber;
    const pl = pilha.concat(nome);
    if (n.selfSize) {
      const dono = pl.slice().reverse().find((x) => x.includes('animations.js')) || pl[pl.length - 1];
      porFuncao.set(dono, (porFuncao.get(dono) || 0) + n.selfSize);
    }
    (n.children || []).forEach((c) => andar(c, pl));
  };
  andar(profile.head, []);
  const lista = [...porFuncao.entries()].sort((a, b) => b[1] - a[1]);
  let nossa = 0;
  for (const [k, v] of lista) if (k.includes('animations.js')) nossa += v;
  console.log(`em ${seg} s de voo: alocação amostrada atribuída a animations.js = ${nossa} bytes`);
  lista.slice(0, 12).forEach(([k, v]) => console.log(String(v).padStart(9), k));
  writeFileSync(resolve(saida, 'alloc.json'), JSON.stringify(lista));
  console.log(erros.join('\n') || 'sem erros');
  await b.close();
}

if (modo === 'pagina') {
  // a página de verdade, com textos, em alguns pontos da rolagem
  const { b, p, erros } = await abrir('?cap');
  await p.waitForFunction(() => window.__pronto === true, null, { timeout: 30000 });
  await p.evaluate(() => document.fonts.ready);
  for (const t of [0, 0.2, 0.48, 0.74, 1]) {
    await p.evaluate((x) => window.__ui(x), t);
    await p.waitForTimeout(400);
    await p.screenshot({ path: resolve(saida, `pagina-${t}.png`) });
  }
  console.log(erros.join('\n') || 'sem erros');
  await b.close();
}
