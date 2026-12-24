import Image from "next/image";

/** Photos of the same size, too far apart for a lazy one to load early. */
export default function LazyImageCdnPage() {
  return ["eager", "lazy", "last"].map((name) => (
    <div key={name} style={{ height: 10_000 }}>
      <Image
        id={name}
        src={`https://images.unsplash.com/${name}`}
        alt={name}
        width={300}
        height={200}
        priority={name === "eager"}
      />
    </div>
  ));
}
