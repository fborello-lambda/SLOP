/** The SLOP button: the one way into the app. `big` is the closing version. */
export function SlopButton({ href, big = false, id }: { href: string; big?: boolean; id?: string }) {
  return (
    <a className={big ? "slop big" : "slop"} id={id} href={href}>
      <b>SLOP</b>
      <span>Open<br />the app</span>
    </a>
  );
}
