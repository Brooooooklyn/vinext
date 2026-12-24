import { readProbe } from "@/lib/probe";

export const getServerSideProps = async () => ({
  props: { value: btoa(JSON.stringify(readProbe())) },
});

export default function ProbePage({ value }: { value: string }) {
  return <pre id="probe">{value}</pre>;
}
