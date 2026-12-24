import type { NextApiRequest, NextApiResponse } from "next";

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const text = "x".repeat(Number(req.query.size ?? 10));
  res.setHeader("Set-Cookie", ["b=2; Path=/", "a=1; Path=/"]);
  switch (req.query.kind) {
    case "json":
      return res.json({ é: text });
    case "end":
      res.setHeader("Content-Type", "text/plain");
      return res.end(text);
    case "write":
      res.setHeader("Content-Type", "text/plain");
      res.write(text);
      return res.end("tail");
    case "reused-buffer": {
      const buffer = Buffer.alloc(3000, "a");
      res.setHeader("Content-Type", "text/plain");
      res.end(buffer);
      buffer.fill("b");
      setTimeout(() => buffer.fill("c"), 0);
      return;
    }
    case "late-error":
      res.json({ é: text });
      await null;
      throw new Error("failed after its response");
    default:
      return res.status(Number(req.query.kind)).json({ é: text });
  }
}
