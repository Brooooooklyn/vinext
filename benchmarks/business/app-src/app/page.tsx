import { FeatureGrid } from "@/components/landing/FeatureGrid";
import { Hero } from "@/components/landing/Hero";
import { Plans } from "@/components/landing/Plans";
import { Questions } from "@/components/landing/Questions";

/** Static: the same for everybody, and rendered at build time. */
export default function LandingPage() {
  return (
    <div data-testid="landing-page">
      <Hero />
      <FeatureGrid />
      <Plans />
      <Questions />
    </div>
  );
}
