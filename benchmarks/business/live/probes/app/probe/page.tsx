import { readProbe } from "@/lib/probe";

export const dynamic = "force-dynamic";

export default function ProbePage() {
  return <pre id="probe">{btoa(JSON.stringify(readProbe()))}</pre>;
}
