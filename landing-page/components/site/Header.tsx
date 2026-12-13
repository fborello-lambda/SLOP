import { REPO_URL } from "@/content/site";

export function Header({ appUrl }: { appUrl: string }) {
  return (
    <header className="top">
      <div className="wrap">
        <a className="mark" href="#top" aria-label="SLOP, top of page">SLOP<small>Spec, Logic, Observe, Prove</small></a>
        <nav aria-label="Page">
          <a href="#machine">The machine</a>
          <a href="#spec">The spec</a>
          <a href="#pipeline">The pipeline</a>
          <a className="keep" href={REPO_URL}>GitHub</a>
          <a className="go" href={appUrl}>Open the app</a>
        </nav>
      </div>
    </header>
  );
}
