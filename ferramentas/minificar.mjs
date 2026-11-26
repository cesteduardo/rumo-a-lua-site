// Gera dist/ com index.html, style.css e animations.js minificados e mostra os tamanhos.
// Uso: node ferramentas/minificar.mjs   (ESBUILD=/caminho/do/esbuild, senão usa o da pasta do GR Frames)
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { gzipSync, brotliCompressSync } from 'node:zlib';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const raiz = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dist = resolve(raiz, 'dist');
mkdirSync(dist, { recursive: true });

// WGSL dentro de /* wgsl */ `...`: o esbuild não mexe em texto de template, então enxugamos antes
let js = readFileSync(resolve(raiz, 'animations.js'), 'utf8');
js = js.replace(/\/\* wgsl \*\/ `([\s\S]*?)`/g, (_, w) => '`' + w
  .replace(/\/\/[^\n]*/g, '')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ')
  .replace(/ ?([{}()\[\],;:=<>+\-*\/&|!?^%@]) ?/g, '$1')
  .replace(/([^\w.])0\.(\d)/g, '$1.$2')
  .trim() + '`');
writeFileSync(resolve(dist, 'animations.pre.js'), js);

const ESB = process.env.ESBUILD || '/home/eduardo/Downloads/GRB (2)/GR Frames - fonte/node_modules/.bin/esbuild';
const esb = (args) => execFileSync(ESB, args, { cwd: raiz, stdio: ['ignore', 'pipe', 'inherit'] });
esb([resolve(dist, 'animations.pre.js'), '--minify', '--target=es2020', '--outfile=' + resolve(dist, 'animations.js')]);
esb([resolve(raiz, 'style.css'), '--minify', '--outfile=' + resolve(dist, 'style.css')]);
execFileSync('rm', ['-f', resolve(dist, 'animations.pre.js')]);

const html = readFileSync(resolve(raiz, 'index.html'), 'utf8')
  .replace(/<!--[\s\S]*?-->/g, '')
  .replace(/>\s+</g, '><')
  .replace(/\s{2,}/g, ' ')
  .trim();
writeFileSync(resolve(dist, 'index.html'), html);

let tot = 0, totGz = 0, totBr = 0;
for (const f of ['index.html', 'style.css', 'animations.js']) {
  const b = readFileSync(resolve(dist, f));
  const gz = gzipSync(b, { level: 9 }).length, br = brotliCompressSync(b).length;
  tot += b.length; totGz += gz; totBr += br;
  console.log(f.padEnd(14), String(b.length).padStart(7), 'B   gzip', String(gz).padStart(6), '  brotli', String(br).padStart(6));
}
console.log('total'.padEnd(14), String(tot).padStart(7), 'B   gzip', String(totGz).padStart(6), '  brotli', String(totBr).padStart(6));
