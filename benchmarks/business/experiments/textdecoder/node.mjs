import http from "node:http";
import { work } from "./w.js";
http
  .createServer((q, r) => {
    const u = new URL(q.url, "http://x");
    r.end(String(work(u.searchParams.get("k"), +u.searchParams.get("n"))));
  })
  .listen(8791, "127.0.0.1");
