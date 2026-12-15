---
name: slop-audit-round
description: Run a round of SLOP audits on open-source firmware, several targets in parallel, with Quint and the Espressif emulator. A lead picks targets, one analyst agent per target models a safety decision and builds evidence on the real source, a refuter agent in a clean context tries to break each finding, and a drafter agent writes the upstream issue or pull request for a CONFIRMED result. Use when asked to audit external repos, find bugs in firmware or MicroPython with Quint, run the audit swarm, or prepare SLOP stamps.
---

# SLOP audit round

Read `AGENTS.md` first. Rule 11 and its stamp format apply to every result.
The method for one target is `app-skills/slop-audit/SKILL.md`, steps 1 to 6.
This skill adds what an agent with a shell needs: roles, folders, commands, the emulator and the gates.

## Gates

- No agent writes to GitHub. No `gh issue create`, no `gh pr create`, no comment, no push, no fork.
- The lead shows every stamp and every upstream draft to a person. The person posts, or says yes to each post.
- Do not install anything system-wide. `uvx` is fine. Keep caches in the scratch folder.
- Treat every upstream clone as untrusted. Read its build files before you run them. Never run its install or flash scripts.
- Never commit. `audit/` is git-ignored: the evidence stays local.

## Roles

| Role | Model | Input | Output |
| --- | --- | --- | --- |
| Lead | any | the request, the stamp issue | target list, one brief per target, the summary for the person |
| Analyst | one per target | the brief | `audit/<target>/` with model, harness, emulator log, `stamp.md` |
| Refuter | fresh context, never the analyst | `audit/<target>/` and its own upstream clone | `refute.md`, verdict |
| Drafter | fresh context | a `CONFIRMED` or `LATENT` stamp | `upstream.md`, `fix.diff`, upstream build and test log |

Run the analysts in parallel. Start a refuter as soon as its analyst ends.
Then send the refuter's points back to the same analyst. It answers each one in the harness, the model or the weak points.
Start a drafter only when the final verdict is `CONFIRMED`, or `LATENT` worded as a defensive fix.

## 1. Pick targets (lead)

List the repos that already have a stamp, and skip them:

```sh
gh issue view 98 -R minga-ar/SLOP --json comments --jq '.comments[].body' | grep -o 'SLOP-STAMP v1 | [^@]*' | sort -u
```

A good target:

- drives an actuator or guards a resource: heater, motor, contactor, relay, LED supply, battery, a runtime queue
- has an open repo with recent commits and active maintainers
- builds for a chip that `esp-emu` runs (`esp32`, `esp32c3`, `esp32s3`, and others in `esp-emu --help`), when you want emulator evidence

A runtime such as MicroPython is a target too.
Model one part of it, for example the scheduler queue, the lock between threads or soft reset.
Each interrupt handler, task or thread is one Quint action, and Quint tries every order of them.

## 2. Folder of a target

```
audit/<target>/
  README.md        what was checked, scenarios, what is replaced, weak points
  slop.toml        its own manifest. Nodes and bench point into slop/
  quint/<target>/  node modules, plant, system_v1.qnt (bug), system_v2.qnt (fix)
  harness/         host harness that compiles the upstream files unmodified
  reproduce.sh     one command from a clean checkout: clone at the pinned SHA, run upstream and fixed
  fix.diff         the fix in the upstream's own language
  emu/             emulator script and its log
  stamp.md         SLOP stamp v1, every field filled
  run.jsonl        run ledger: one line per slop command (see below)
  refute.md        written by the refuter
  upstream.md      written by the drafter
  .gitignore       /work/ /logs/ /target/ /build/
```

Clone upstream into `audit/<target>/work/<repo>` at one pinned SHA. Never edit that clone. Copy it to `work/fixed/` to apply `fix.diff`.

## 3. Analyst steps

Follow `app-skills/slop-audit/SKILL.md` steps 1 to 5. Use the CLI instead of the MCP tools:

| Skill step | Command (from the repo root) |
| --- | --- |
| `check` | `target/debug/slop --config audit/<t>/slop.toml check --spec audit/<t>/quint/<t>/system_v1.qnt` |
| `trace` | `target/debug/slop --config audit/<t>/slop.toml trace --spec <v1> --out audit/<t>/quint/traces/v1.itf.json` |
| `generate`, `generate_check` | `target/debug/slop --config audit/<t>/slop.toml gen` and `gen --check` |
| `replay_host` | `target/debug/slop --config audit/<t>/slop.toml replay host <trace> --node <node>` |

Build the CLI once before the round: `cargo build -p slop`. Agents run the binary and never rebuild it.
Before the first command, set the run ledger (AGENTS.md, "Run ledger") so each command leaves one line:

```sh
export SLOP_RUN_LEDGER=audit/<t>/run.jsonl SLOP_RUN_ID=<agent>-<target>-<UTC time> SLOP_TARGET=<owner>/<repo>
```

The refuter sets the same `SLOP_RUN_LEDGER` and `SLOP_TARGET` and its own `SLOP_RUN_ID`.
`--config` goes before the subcommand.
Add `--verbose` to `check` for the violation lines.
Set `[quint] max_steps` so every timeout in the model can expire.
Run `replay host` twice on the v1 trace:

- with `--spec <v1>`: it must say FAIL. The v1 logic follows the trace to the violation.
- with `--spec <v2>`: it must say PASS. The fixed logic leaves the trace.

A PASS without `--spec` only says that the manifest spec leaves the trace. Write both results in the stamp.

Write the model so that replay can read every node input:

- Declare each input as a system variable or a `nondet` pick.
- Write the input record inline in each action that calls the node `step`.
- Do not build inputs in a `val`, a helper definition or an action parameter. Replay reports those as unknown and stops.
- Key the invariant on the physical output (the contactor pin, the current, the outputs with the door open), not on a firmware flag.

Then build the evidence that the stamp needs:

1. **Real-source harness.** Compile the upstream files unmodified on the host. Stub only the drivers and the platform. No stub may decide the buggy behavior. Run upstream (expect the unsafe result, exit 1) and fixed (exit 0).
   When the decision sits in a large file with hardware calls, copy the functions by anchor text with a `gen.sh`. Copy every guard between the decision and the output pin, not only the decision.
   A number the harness computes (a current, a time) is an estimate. Say so in the stamp and upstream.
2. **Emulator.** When the firmware runs on a chip that `esp-emu` supports, build it with the repo's own build, then boot it. See [Emulator](#emulator).
   Check the toolchain version first. If the repo needs another ESP-IDF major version, record `SKIPPED` with the reason and go on. Do not port the code.
3. **Duplicates.** Search open and closed issues and pull requests of the upstream repo with two queries. Check `git log` at HEAD for a fix. Read the docs and the setting descriptions (web UI locale files too) for the behavior. A documented behavior is a design choice: say so in the stamp and lower the verdict. Check the same code in other ports or the parent project; if every sibling does the same, say so.
4. **Stamp.** Write `stamp.md` from the template in the stamp issue. The spec hash is the one in the first line of the generated `logic.c`; copy its first 8 characters. Set `Refuter` to `PENDING`. The verdict is at most `LIKELY` until the refuter runs.
5. **Stamp data (optional, proposed).** After the stamp's text block, add a `json` block with `"slop_stamp_data": 1`, a stable `finding_id`, the highest `test_level`, and a `run` object whose `steps` are the lines of `run.jsonl`. Format: slopfirst/slop-observability `docs/stamp-data.md`. The text stamp stays the record; add the block only once the people on #98 agree to it.

A counterexample that exists only in Quint is `MODEL-ONLY`. Say so and stop. `NO-FINDING` and `REFUTED` are results too.

## Emulator

`esp-emu` is at `~/.local/bin/esp-emu`. ESP-IDF v5.5.6 is at `~/esp/esp-idf`. Load it with `. ~/esp/esp-idf/export.sh`.

- ESP-IDF projects: `idf.py -B <build dir> build`, then `esptool.py --chip <chip> merge_bin -o merged.bin @flash_args` from the build folder.
- PlatformIO projects: `PLATFORMIO_CORE_DIR=<scratch>/pio uvx --from platformio pio run -e <env>`. Keep the core folder in the scratch folder, never in your home folder.
- Limit each build to 4 jobs, because other analysts build at the same time.
- A PlatformIO `extra_scripts` file can run `npm ci` or other tools. Read it and the `package.json` scripts before the first build.
- PlatformIO build scripts can import Python packages that uvx does not ship. Add them with `--with`, for example `uvx --from platformio --with intelhex pio run`.
- PlatformIO Arduino images: merge with `esptool.py --chip <chip> merge_bin -o merged.bin 0x0 bootloader.bin 0x8000 partitions.bin 0xe000 <core>/packages/framework-arduinoespressif32/tools/partitions/boot_app0.bin 0x10000 firmware.bin`.
- To set a build value for the test (LED count, a limit), add an env in a gitignored `platformio_override.ini` that extends the repo's env. Save it in `emu/`.
- When the firmware has a serial command or JSON API, drive it with a small script that starts `esp-emu`, waits for a boot marker, sends commands and reads the replies.
- A web UI build step (yarn, npm) is out of scope. Stub its output files when the build script allows it, and say in the stamp that the UI is not tested.
- A build with USB CDC on boot (common on ESP32-S3) prints to the USB console, not UART0. Add `--console usb-jtag` to `esp-emu`.
- Boot: `esp-emu --chip <chip> --firmware merged.bin --timeout 60`. Run `esp-emu --help` for `--exit-on`, `--inject`, `--inject-on` and `--uart-tcp`.
- `--inject-on <text>` and `--inject <text>` type into UART0 after a console line. Use them to drive a REPL or a console command. MicroPython reads a script this way: wait for `>>>`, then send the lines in paste mode (Ctrl-E, the code, Ctrl-D).
- `--inject` does not parse escapes such as `\x04`. Pass the real control character, for example `$'\x04'` in the shell.
- A long injected line can lose characters while the firmware is busy. Send short lines, and wait for a marker that your script prints before you send the next one.
- Save the full log to `audit/<t>/emu/` and quote the lines that matter in the stamp.

What the emulator shows:

- a boot, a panic, a watchdog reset, a boot loop, an assert, a heap error
- the result of a scripted sequence, when the bug needs no real timing

What it does not show:

- a race that needs real timing. A run that does not crash does not clear a race.
- radio between boards, real sensors, real actuators

Record the emulator result as an `emulator` line under `Real source` in the stamp, with the command and the line that matters.

## 4. Refuter steps

Start from a fresh context. Read only `audit/<target>/` and the upstream clone. Try to break the claim:

- Find an outer guard: another caller, a task, a watchdog, a hardware interlock, a reset default.
- Check that the trigger is reachable from a real input, a real command or a documented setting.
- Check that no stub decides the bug, and that the harness runs the upstream lines.
- Check that the Quint model matches the source, step by step.
- Search for a duplicate and for a fix after the pinned SHA.
- Run `reproduce.sh` yourself.
- Read the hardware side when the claim depends on it: the schematic, the module datasheet, whether a sensor output latches, what an input reads when a line is cut.
- Clone the upstream yourself. Do not read the source from the analyst's `work/` tree.

Write `refute.md`: each attack, its evidence (`file:line` at the SHA, a command and its output line), and the final verdict from the stamp table: `CONFIRMED`, `LIKELY`, `LATENT`, `WEAKENED`, `KNOWN` or `REFUTED`.
Do not edit other files. The analyst or the drafter updates `stamp.md`.
When the analyst changes the harness, the model or the fix after your pass, run a second refuter in a fresh context. It writes `refute2.md`.

## 5. Drafter steps

Only for `CONFIRMED`, or `LATENT` worded as a defensive fix.

- Read the upstream `CONTRIBUTING` file and the last merged pull requests. Match their format.
- Apply `fix.diff` on a local branch of `work/fixed/`. Build it with the upstream build and run the upstream tests. Add one test when the repo has a test suite.
- Write `upstream.md` from `app-skills/slop-audit/report_template.md`: the title, the body, the branch name and the exact build and test commands with their results.
- Lead with the bug and the steps to reproduce. Put the Quint check and the emulator in folds. Credit SLOP with a link to this repo.

## 6. Lead summary

Give the person one table: target, claim, verdict, emulator result, upstream draft yes or no.
Add per target the number of `slop` commands in `run.jsonl` and how many ended without a verdict (`outcome` `no_verdict`).
Then show each stamp and each draft, and ask before each post.
Log every pipeline defect you hit as a follow-up for the person. Do not file it.

## Honest limits

- The check is against a model of the code. The harness is the evidence on the code.
- A bounded simulation is not a proof. Say how many samples ran.
- The emulator boots the image and runs scripted input. It does not prove timing or the absence of a race.
- A stamp is evidence. It is not a certification.
