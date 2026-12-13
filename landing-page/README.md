# Landing page

One page, built with Next.js and React and exported as static files. It has no server part.

## Run

```sh
pnpm install
pnpm --filter landing-page dev
```

Open <http://localhost:5180>.

```sh
pnpm --filter landing-page build       # writes out/, plain files for any static host
pnpm --filter landing-page test        # needs Node 24: the tests import the .ts files directly
pnpm --filter landing-page typecheck   # writes the Next.js route types, then runs tsc
```

`SLOP_APP_URL` sets where the SLOP button goes. It is read when the page is built. The default is `http://127.0.0.1:5173/`, the address the app server prints. `off` greys out the button and the header link, for a build where the app is not public yet. Any other value that is not an `http` or `https` URL stops the build.

The button carries no token. The app server (#36) keeps its session in a cookie for the host `127.0.0.1`, set when you open the one-time link that `pnpm --filter app dev` prints. After that the button opens the app with no extra step. Do not change the host to `localhost`: the cookie would not apply.

## Deploy

The page is live at <https://slop.from.ar>, on the Vercel project `slop`. It is built with `SLOP_APP_URL=off` until the app is public.
`.github/workflows/landing-page.yml` runs when `landing-page/` changes. It deploys a preview for a pull request and production from `main`.
The Vercel project's root directory is `landing-page/`. To deploy by hand from the repo root, run `vercel build --prod`, then `vercel deploy --prebuilt --prod`.
The DNS for `slop.from.ar` is a CNAME in Cloudflare to `cname.vercel-dns.com`, with the proxy off.

The exported page expects to sit at the root of its host. To serve it under a path, set `basePath` in `next.config.mjs`.

## Files

| Path | Content |
| --- | --- |
| `app/` | The page: `layout.tsx` (head, fonts), `page.tsx` (the sections in order), `globals.css` (the cascade order). |
| `components/site/` | Header, footer, the SLOP button, the section wrapper. |
| `components/hero/` | The first screen. |
| `components/bench/` | The button bench: state (`BenchProvider`), revision switch, scope, controls. `drawing/` is the block diagram, one component per part. |
| `components/dose/` | The same bug in a pill dispenser: the two listings and the real recalls. |
| `components/why/` | Why it matters in healthcare. |
| `components/pipeline/` | The four stages with their commands, the report sketch, the planned board registry, the limits. |
| `components/close/` | The last screen. |
| `lib/` | Plain TypeScript with no React: `sim.ts` (the two firmware revisions, illustration only), `bench-state.ts` (bench state and the coach text), `app-url.ts`, `cloud.ts` (a drawing helper, illustration only). |
| `content/` | Data the components show: the dose listings and recalls (`dose.ts`), limits, and the `slop` commands with what runs today. |
| `styles/` | `tokens.css` (design tokens), `base.css`, `modes.css` (high contrast, reduced motion). |
| `fonts/` | The three fonts and their licences. |
| `test/` | Checks on the model, the bench state, the claims in the text and the built page. |
| `DESIGN.md` | The design rules. |

A component keeps its styles in a `.css` file next to it. The class names are plain, not CSS modules: `app/globals.css` imports every file in one fixed order, and that order is the cascade. A new stylesheet must be added there. A test fails if it is not.

Components that hold state start with `"use client"`. The rest render when the page is built, so the drawing, the diagrams and the listings are in the HTML before any script runs.

## What is real on this page

- **The bench is an illustration.** `lib/sim.ts` is written by hand for this page. It is not SLOP logic and it is not generated. Do not copy it into firmware.
- **The Quint output is recorded.** It comes from Quint 0.35.0 on the spec shown in the page and on a copy of `main.c` typed into Quint by hand. Nothing runs in the browser.
- **The report and the board registry are sketches.** Their values are examples. The registry is planned.
- **The recalls are real.** Each one in `content/dose.ts` links to its source.
- **The limits are the Limits list of the repo README.** Keep them word for word and in the same order. A test compares them.

## Keep in step with the repo

- The `runs today` and `planned` chips come from `content/commands.ts`. Set `runs` to `true` in the pull request that lands the command. A test refuses `runs: true` while the command's module is missing.
- The commands in `components/close/Close.tsx` must run as written on a fresh clone. `slop check` finds the bug in `system_v1.qnt` and exits non-zero, as the page says.
- The pipeline text follows the root `AGENTS.md`: the power fault, the 3 s freshness rule for the tank and the cistern, the beta Lean proof, the KiCad pin map, the emulator and the serial update.
- The page loads nothing from the network: no font service, no script, no image host. A test checks the source for it.
