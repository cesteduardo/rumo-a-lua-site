# Rumo à Lua: página do jogo

Página de apresentação do jogo **Rumo à Lua** (a capivara com emprego, o foguete de sucata e os 384.400 km). O fundo é uma cena desenhada em tempo real com **WebGPU**, sem nenhuma imagem, modelo ou motor: céu em aquarela, quintal, nuvens, linha de Kármán, órbita e a chegada à Lua, tudo procedural nos shaders.

- `index.html`, `style.css`, `animations.js`: a página inteira.
- `dist/`: as mesmas três peças minificadas (`node ferramentas/minificar.mjs`).
- `verificacao/`: roteiro de medição e o relatório (`RELATORIO.md`).

## Controles

Role a página para decolar. Em **Pilotar agora** os controles do jogo valem na própria página:

| Tecla | Ação |
|---|---|
| A / D, setas ou mouse | Mexer o foguete |
| W, seta para cima, espaço ou clique | Turbo nos motores laterais |
| Esc | Sair |

## Modos de verificação

- `index.html?voo&perf`: voo roteirizado de 60 s, com consultas de tempo da GPU e registro de quadros (resultado em `window.__perf`).
- `index.html?cap`: captura determinística, quadro a quadro, lida direto da GPU (o Chrome headless não compõe canvas WebGPU no print).
- `node verificacao/medir.mjs <poses|filme|perf|alloc|pagina>`.

Sem WebGPU (por exemplo, Firefox sem a opção ligada), a página mostra um céu em degradê e um aviso; os textos seguem iguais.
