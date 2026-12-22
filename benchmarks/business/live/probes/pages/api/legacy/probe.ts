import type { NextApiRequest, NextApiResponse } from "next";
import { readProbe } from "@/lib/probe";

export default function handler(_request: NextApiRequest, response: NextApiResponse) {
  response.json(readProbe());
}
