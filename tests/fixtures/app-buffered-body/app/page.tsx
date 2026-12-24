export const revalidate = 3600;

export default function CachedPage() {
  return <p>{`cached page é ${"x".repeat(2000)}`}</p>;
}
