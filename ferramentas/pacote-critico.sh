#!/bin/sh
# Monta o pacote do crítico visual a partir de verificacao/saida: poses, mosaicos e recortes 1:1.
set -e
cd "$(dirname "$0")/../verificacao"
C="critico/$1"; S=saida
mkdir -p "$C"
cp $S/[1-6]-*.png "$C/"
for g in a b c d e; do
  ffmpeg -loglevel error -y -framerate 60 -i $S/f-$g-%03d.png -vf "select='not(mod(n\,10))',scale=640:360,tile=3x3" -frames:v 1 "$C/seq-$g-mosaico.png"
  ffmpeg -loglevel error -y -framerate 60 -start_number 40 -i $S/f-$g-%03d.png -vf "crop=640:360:1000:440,tile=3x2" -frames:v 1 "$C/seq-$g-recorte-foguete.png"
  ffmpeg -loglevel error -y -framerate 60 -start_number 40 -i $S/f-$g-%03d.png -vf "crop=640:360:200:80,tile=3x2" -frames:v 1 "$C/seq-$g-recorte-fundo.png"
done
ls $S/f-*.png | sort | sed "s|^|file '$PWD/|; s|$|'|" > "$C/lista.txt"
ffmpeg -loglevel error -y -f concat -safe 0 -r 60 -i "$C/lista.txt" -c:v libx264 -crf 14 -pix_fmt yuv420p -r 60 "$C/voo-trechos.mp4"
rm "$C/lista.txt"
