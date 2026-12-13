import { REPO_URL } from "@/content/site";

export function Header({ appUrl }: { appUrl: string | null }) {
  return (
    <header className="top">
      <div className="wrap">
        <a className="mark" href="#top" aria-label="SLOP, top of page">SLOP<small>Spec, Logic, Observe, Prove</small></a>
        <nav aria-label="Page">
          <a href="#dose">The bug</a>
          <a href="#why">Healthcare</a>
          <a href="#pipeline">How it works</a>
          <a className="keep" href={REPO_URL}>GitHub</a>
          {appUrl ? <a className="go" href={appUrl}>Open the app</a> : <span className="go off" aria-disabled="true">App coming soon</span>}
        </nav>
      </div>
    </header>
  );
}
