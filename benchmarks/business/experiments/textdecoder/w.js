const enc = new TextEncoder();
const make = (n, u) => {
  const s = '<div class="card">Trail shoe</div>'.repeat(Math.ceil(n / 34)).slice(0, n - 2);
  return enc.encode(s + (u ? "é" : "ab"));
};
const B = {};
for (const n of [512, 4096, 16384, 65536])
  for (const u of [0, 1]) B[n + (u ? "u" : "a")] = make(n, u);
export function work(key, times) {
  const d = new TextDecoder();
  let t = 0;
  for (let i = 0; i < times; i++) t += d.decode(B[key]).length;
  return t;
}
export default {
  fetch(r) {
    const u = new URL(r.url);
    return new Response(String(work(u.searchParams.get("k"), +u.searchParams.get("n"))));
  },
};
