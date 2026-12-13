/** The SLOP button: the one way into the app. `big` is the closing version. */
export function SlopButton({ href, big = false, id }: { href: string | null; big?: boolean; id?: string }) {
  if (href === null) {
    return (
      <span className={big ? "slop big off" : "slop off"} id={id} aria-disabled="true">
        <b>SLOP</b>
        <span>The app<br />is coming soon</span>
      </span>
    );
  }
  return (
    <a className={big ? "slop big" : "slop"} id={id} href={href}>
      <b>SLOP</b>
      <span>Open<br />the app</span>
    </a>
  );
}
