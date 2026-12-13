import { REPO_URL } from "@/content/site";

export function Footer() {
  return (
    <footer className="end">
      <div className="wrap">
        <span>SLOP: Spec, Logic, Observe, Prove.</span>
        <span>The bench and the diagrams on this page are illustrations. The Quint output is recorded.</span>
        <a href={REPO_URL}>Source on GitHub</a>
      </div>
    </footer>
  );
}
