# Relatório de verificação

**Máquina:** CachyOS, GTX 1660 Super (driver 615.78), Ryzen 5 4500, 32 GB. **Navegador:** Chrome for Testing 151 em modo headless, com WebGPU em Vulkan na placa real (adaptador `nvidia/turing`). Não havia Chrome 157 instalado.

**Resolução:** 1920×1080, a do monitor. Também medi em 2560×1440, a do pedido original.

## Portões

| Portão | Meta | Resultado |
|---|---|---|
| Tempo médio de GPU, 1080p | ≤ 11 ms | **4,48 ms** |
| Pior quadro de GPU, 1080p | < 16,7 ms | **6,68 ms** |
| Quadros perdidos no voo de 60 s | 0 | **0** |
| Crítico visual | nada acima de "menor" | **passou na 4ª rodada** (`REVISAO-CRITICO.md`) |

## Desempenho: voo roteirizado de 60 s

`index.html?voo&perf` voa do quintal até a Lua com roteiro fixo: subida, nuvens, linha de Kármán, órbita e Lua. O roteiro inclui virar de um lado para o outro e quatro rajadas de turbo. São 3.600 quadros medidos depois de 40 quadros de aquecimento.

O tempo de GPU sai de consultas de *timestamp*, do começo do passe da cena ao fim do passe final, em todos os quadros.

| | média | p50 | p99 | máx |
|---|---|---|---|---|
| **GPU, 1920×1080** | 4,48 ms | 4,18 ms | 6,34 ms | 6,68 ms |
| GPU, 2560×1440 | 5,42 ms | 5,42 ms | 8,12 ms | 8,45 ms |
| Intervalo entre quadros, 1080p | 16,67 ms | 16,70 ms | 16,80 ms | 16,80 ms |
| JS do quadro (simulação e HUD), 1080p | 0,02 ms | 0,00 ms | 0,10 ms | 0,20 ms |
| JS do quadro (chamadas WebGPU), 1080p | 0,14 ms | 0,10 ms | 0,30 ms | 0,50 ms |

- **Intervalos entre quadros:** o Chrome headless compõe a 60 Hz. Todos os intervalos ficaram entre 16,6 e 16,8 ms, sem nenhum quadro perdido. O contador "> 16,7 ms" do roteiro marca 2.225 só pela granularidade da medição: 16,70 a 16,80 ms é o próprio período de 60 Hz.
- **Monitor a 75 Hz (13,3 ms):** sobra folga de mais de 6 ms por quadro no pior caso.
- **Variação entre rodadas:** a média de GPU ficou entre 3,1 e 5,4 ms ao longo do trabalho, porque o clock da placa muda com a carga e o Vivaldi e outros apps dividiam a GPU. Nenhuma rodada passou de 9 ms em nenhum quadro.
- **Limite desta medição:** o modo headless não apresenta na tela. Para medir o ritmo real no monitor, rode o mesmo voo numa janela de verdade:
  ```
  chrome --enable-unsafe-webgpu --enable-features=Vulkan "file://$PWD/index.html?voo&perf"
  ```
  O resultado fica em `window.__perf` ao fim de 60 s.
- **Séries completas:** `perf-1920x1080.json` e `perf-2560x1440.json`.

## Alocação de JS por quadro

`node verificacao/medir.mjs alloc` liga o perfil de alocação do V8 por amostragem durante 20 s de voo, a 256 bytes por amostra e contando também os objetos já recolhidos.

| Origem | Bytes em 20 s | Por quadro |
|---|---|---|
| `render`: objetos que a API WebGPU cria a cada quadro (encoder, 2 passes, command buffer, textura e view da tela) | 278 KB | ~230 B |
| `frame`: o `now` que o navegador passa ao rAF | 17 KB | ~15 B |
| `step`: resíduo de amostragem | 13 KB | ~11 B |
| Simulação, partículas, HUD e roteiro | 0 | 0 |

A primeira versão alocava cerca de 3 KB por quadro. Três mudanças zeraram isso:

1. Todo o estado numérico passou para um `Float64Array` pré-alocado. Número guardado em campo de objeto ou em variável de closure vira HeapNumber, e a semente do gerador aleatório nem cabia num Smi.
2. Saíram os argumentos e retornos numéricos das funções quentes (`emit`, `step`, `rnd`, curva do roteiro).
3. O JIT é aquecido na carga: o voo é simulado fora da tela antes do primeiro quadro, para o V8 não desotimizar no meio do voo.

O que sobra é o mínimo que a API WebGPU exige por quadro. São cerca de 15 KB/s, longe de disparar uma coleta durante o voo.

## Tamanho

Gerado por `node ferramentas/minificar.mjs`, com esbuild e o WGSL enxugado. A versão em `dist/` renderiza idêntica, pixel a pixel, ao código-fonte.

| Arquivo | Minificado | gzip | brotli |
|---|---|---|---|
| index.html | 4.803 B | 1.930 B | 1.676 B |
| style.css | 8.089 B | 2.643 B | 2.336 B |
| animations.js | 36.542 B | 15.030 B | 13.384 B |
| **Total** | **49.434 B** | **19.603 B** | **17.396 B** |

As fontes Lilita One e Patrick Hand, as mesmas do jogo, vêm do Google Fonts e não entram na conta. Não há nenhuma imagem, textura nem modelo.

## Cena

**Tudo é procedural nos shaders WGSL:**
- **Paisagem:** céu em lavagem de aquarela, morros, casinha, árvores e plataforma.
- **Nuvens:** três camadas em paralaxe.
- **Astros:** Terra (ruído de gradiente 3D com detalhe pelo tamanho na tela), Lua com mares e crateras, e estrelas.
- **Foguete:** desenhado por SDF com contorno de tinta (cone de trânsito, barril, escotilha, capivara, motores laterais, aletas e chamas).
- **Fumaça:** 256 partículas instanciadas.
- **Acabamento:** grão de papel e pontilhado contra faixas no passe final.

**Pipeline:** um passe em `rgba16float` (fundo, fumaça e foguete) e um passe final para a tela (nuvem da frente, riscos de velocidade, papel e pontilhado).

**Controles do jogo na página:** A/D, setas ou mouse para mexer. W, seta para cima, espaço ou clique para o turbo. Esc para sair.
