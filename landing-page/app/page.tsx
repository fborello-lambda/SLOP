import { Close } from "@/components/close/Close";
import { Hero } from "@/components/hero/Hero";
import { MachineSection } from "@/components/machine/MachineSection";
import { Pipeline } from "@/components/pipeline/Pipeline";
import { Footer } from "@/components/site/Footer";
import { Header } from "@/components/site/Header";
import { SpecSection } from "@/components/spec/SpecSection";
import { appUrl } from "@/lib/app-url";

export default function Page() {
  // Read when the page is built. See lib/app-url.ts.
  const app = appUrl();
  return (
    <>
      <a className="skip" href="#top">Skip to content</a>
      <Header appUrl={app} />
      <main id="top">
        <Hero appUrl={app} />
        <MachineSection />
        <SpecSection />
        <Pipeline />
        <Close appUrl={app} />
      </main>
      <Footer />
      <noscript><p style={{ padding: 24 }}>The bench on this page needs JavaScript. The text does not.</p></noscript>
    </>
  );
}
