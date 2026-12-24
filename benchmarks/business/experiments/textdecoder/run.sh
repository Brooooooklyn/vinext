#!/bin/bash
# CPU time of TextDecoder.decode() in workerd and Node.js: ASCII (a) and ASCII with one "é" at the end (u).
#   WORKERD=<binary> NODE=<binary> bash run.sh
cd "$(dirname "$0")" || exit 1
WORKERD=${WORKERD:-../../harness/node_modules/workerd/bin/workerd} NODE=${NODE:-node}
cpu() { awk '{print $1}' "/proc/$1/schedstat"; }
taskset -c 1 "$WORKERD" serve w.capnp >/dev/null 2>&1 & A=$!
taskset -c 1 "$NODE" node.mjs & B=$!
sleep 1.5
for k in 512a 512u 4096a 4096u 16384a 16384u 65536a 65536u; do
  n=$((40000000 / ${k%?}))
  for p in "8790 $A workerd" "8791 $B node"; do
    set -- $p
    curl -s "http://127.0.0.1:$1/?k=$k&n=$((n / 10))" >/dev/null
    before=$(cpu "$2")
    curl -s "http://127.0.0.1:$1/?k=$k&n=$n" >/dev/null
    echo "$k $3 $((($(cpu "$2") - before) / n)) ns per decode"
  done
done
kill $A $B
