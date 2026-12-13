//! `slop emu`: boots the merged image of one board in Espressif's esp-emu and
//! judges the console log as it comes. It proves that the image starts. It
//! does not replace LARP: the emulator has no radio between instances.
//!
//! slop stops the emulator itself, on the ready line, on a crash, at the
//! timeout and on Ctrl-C, through [`proc`]. esp-emu also gets a `--timeout` a
//! little longer than slop's, so it ends even if slop is killed hard.

use std::env;
use std::fs::{self, File};
use std::io::{self, BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use anyhow::{Context, Result, anyhow, bail};
use serde::Deserialize;

use crate::build;
use crate::config::Project;
use crate::exit::{self, Code};
use crate::proc;

const BIN: &str = "esp-emu";
const VERSION: &str = "1.5.0";
/// The file in the firmware project of a board that `slop emu` reads.
pub const SETTINGS: &str = "emu.toml";
/// Log lines shown when an image fails.
const TAIL_LINES: usize = 30;
/// How long the log keeps running after the ready line, so a crash right
/// after it still fails the image.
const SETTLE_READY: Duration = Duration::from_secs(2);
/// How long the log keeps running after a crash line, to catch the backtrace.
const SETTLE_CRASH: Duration = Duration::from_secs(1);
/// How long esp-emu gets between SIGTERM and SIGKILL.
const STOP_GRACE: Duration = Duration::from_secs(3);
/// esp-emu's own `--timeout` is this much longer than slop's. It only ends an
/// emulator that slop could not stop.
const BACKSTOP_SECS: u32 = 30;

/// Console text that only a crash prints. `Rebooting...` is not here: the
/// panic handler prints it after one of these lines, and a restart that the
/// firmware asks for is judged by its reset reason instead.
const CRASH: &[&str] = &[
    "Guru Meditation",
    "panic'ed",
    "abort() was called",
    "ESP_ERROR_CHECK failed",
    "assert failed",
    "Backtrace:",
    "Task watchdog got triggered",
    "Interrupt wdt timeout",
    "Brownout detector was triggered",
    "A stack overflow in task",
    "Stack smashing protect failure",
    "CORRUPT HEAP",
    "CPU halted",
    "Firmware abort",
];
/// Words of a ROM reset reason (`rst:0x7 (TG0WDT_SYS_RST)`) that mean a crash.
const ROM_CRASH_RESETS: &[&str] = &["WDT", "BROWN", "LOCKUP", "GLITCH"];
/// Words of a ROM reset reason that mean a software reset.
const ROM_SW_RESETS: &[&str] = &["SW_SYS_RST", "SW_CPU_RST", "SW_RESET"];
/// Requested restarts that a run may hold. An OTA needs one; more is a loop.
const MAX_RESTARTS: usize = 2;
/// `reset=` values of the `slop_boot` line (`tank boot=2 reset=sw slot=ota_1`)
/// that mean a crash.
const BOOT_CRASH_RESETS: &[&str] = &[
    "panic",
    "int_wdt",
    "task_wdt",
    "wdt",
    "brownout",
    "cpu_lockup",
    "pwr_glitch",
];

/// `firmware/<board>/emu.toml`.
#[derive(Debug, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Settings {
    /// Console text that shows the app is up.
    pub ready: String,
    #[serde(default)]
    pub console: Console,
    /// Read-back I2C devices, as `--i2c-dev` takes them: `PORT:ADDR[,width=2]`.
    #[serde(default)]
    pub i2c: Vec<String>,
}

/// The `--console` value. `auto` follows the ESP-IDF console from boot to app.
#[derive(Debug, Default, Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Console {
    #[default]
    Auto,
    Uart0,
    UsbJtag,
    UsbCdc,
}

impl Console {
    fn arg(self) -> &'static str {
        match self {
            Console::Auto => "auto",
            Console::Uart0 => "uart0",
            Console::UsbJtag => "usb-jtag",
            Console::UsbCdc => "usb-cdc",
        }
    }
}

/// Parses the text of an `emu.toml`.
pub fn parse_settings(text: &str) -> Result<Settings> {
    let settings: Settings = toml::from_str(text)?;
    if settings.ready.trim().is_empty() {
        bail!("`ready` is empty. Set it to the console text that shows the app is up");
    }
    Ok(settings)
}

/// What a log line changed, for the loop that decides when to stop.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Event {
    /// Nothing that matters.
    None,
    /// The ready line, after every restart so far was explained.
    Ready,
    /// A crash. The verdict is fixed.
    Crash,
    /// A new boot started. The ready line must show again.
    Restart,
}

/// The outcome of a log.
#[derive(Debug, PartialEq, Eq)]
pub enum Verdict {
    /// The ready line showed and nothing crashed. `restarts` counts the
    /// restarts that the firmware asked for (`esp_restart`, as after an OTA).
    Ready { restarts: usize },
    /// The line that shows the crash.
    Crashed(String),
    /// No ready line and no crash.
    NotReady,
}

/// Reads a console log line by line.
///
/// A crash line fails the image, even after the ready line. A second boot
/// passes only when the `slop_boot` line says `reset=sw`, the ROM `rst:` line
/// (if any) agrees, and no crash came before it. The ROM line alone is not
/// enough: a panic on the ESP32-C3 also resets with `RTC_SW_SYS_RST`. A panic
/// prints its crash line before it reboots, so a reboot after a panic still
/// fails. More than [`MAX_RESTARTS`] requested restarts is a restart loop.
#[derive(Debug)]
pub struct Judge {
    ready: String,
    boots: usize,
    restarts: usize,
    ready_seen: bool,
    crash: Option<String>,
    /// The boot line of a restart whose reset reason has not shown yet.
    unexplained: Option<String>,
    /// The ROM reset reason of the current boot, if the ROM printed one.
    rom_reason: Option<String>,
    /// An `ESP-ROM:` line came and its bootloader line has not.
    in_rom: bool,
}

impl Judge {
    pub fn new(ready: &str) -> Self {
        Self {
            ready: ready.to_string(),
            boots: 0,
            restarts: 0,
            ready_seen: false,
            crash: None,
            unexplained: None,
            rom_reason: None,
            in_rom: false,
        }
    }

    pub fn feed(&mut self, line: &str) -> Event {
        if self.crash.is_some() {
            return Event::None;
        }
        let line = line.trim();
        if CRASH.iter().any(|c| line.contains(c)) {
            return self.crashed(line.to_string());
        }
        if self.starts_boot(line) {
            self.boots += 1;
            self.rom_reason = None;
            if self.boots > 1 {
                self.ready_seen = false;
                self.unexplained = Some(line.to_string());
                return Event::Restart;
            }
            return Event::None;
        }
        if let Some(reason) = rom_reset(line) {
            if ROM_CRASH_RESETS.iter().any(|r| reason.contains(r)) {
                return self.crashed(line.to_string());
            }
            self.rom_reason = Some(reason.to_string());
        }
        if let Some(reason) = boot_reset(line) {
            if BOOT_CRASH_RESETS.contains(&reason) {
                return self.crashed(line.to_string());
            }
            if self.unexplained.is_some() {
                return self.explain(reason, line);
            }
        }
        if !self.ready_seen && is_ready_line(line, &self.ready) {
            if let Some(boot) = self.unexplained.take() {
                return self.crashed(format!(
                    "the image restarted and its boot line gives no `reset=` reason, so slop \
                     cannot tell a requested restart from a crash (boot line `{boot}`)"
                ));
            }
            self.ready_seen = true;
            return Event::Ready;
        }
        Event::None
    }

    pub fn verdict(&self) -> Verdict {
        match (&self.crash, self.ready_seen) {
            (Some(line), _) => Verdict::Crashed(line.clone()),
            (None, true) => Verdict::Ready {
                restarts: self.restarts,
            },
            (None, false) => Verdict::NotReady,
        }
    }

    /// A boot starts at the ROM banner, or at the bootloader line when the ROM
    /// printed no banner (esp-emu `--skip-rom`).
    fn starts_boot(&mut self, line: &str) -> bool {
        if line.contains("ESP-ROM:") {
            self.in_rom = true;
            return true;
        }
        if line.contains("2nd stage bootloader") {
            return !std::mem::replace(&mut self.in_rom, false);
        }
        false
    }

    /// Judges the `reset=` value of the boot line after a restart.
    fn explain(&mut self, reason: &str, line: &str) -> Event {
        self.unexplained = None;
        if reason != "sw" {
            return self.crashed(format!(
                "the image restarted with `reset={reason}`, not a requested software reset \
                 (`{line}`)"
            ));
        }
        if let Some(rom) = &self.rom_reason
            && !ROM_SW_RESETS.iter().any(|r| rom.contains(r))
        {
            return self.crashed(format!(
                "the boot line says `reset=sw` but the ROM says `{rom}` (`{line}`)"
            ));
        }
        self.restarts += 1;
        if self.restarts > MAX_RESTARTS {
            return self.crashed(format!(
                "restart loop: {} requested restarts, at most {MAX_RESTARTS} pass",
                self.restarts
            ));
        }
        Event::None
    }

    fn crashed(&mut self, line: String) -> Event {
        self.crash = Some(line);
        Event::Crash
    }
}

/// The reason of a ROM reset line: `rst:0xc (RTC_SW_CPU_RST),boot:0x8 ...`.
fn rom_reset(line: &str) -> Option<&str> {
    let rest = &line[line.find("rst:0x")?..];
    let open = rest.find('(')?;
    let close = rest[open..].find(')')? + open;
    Some(&rest[open + 1..close])
}

/// An ESP-IDF info line (`I (250) tank: ...`) that holds the ready text. Error
/// and warning lines, ROM lines and bootloader lines (tag `boot`) never count.
fn is_ready_line(line: &str, ready: &str) -> bool {
    let Some(rest) = line.strip_prefix("I (") else {
        return false;
    };
    let Some((_, rest)) = rest.split_once(") ") else {
        return false;
    };
    let Some((tag, text)) = rest.split_once(':') else {
        return false;
    };
    tag != "boot" && text.contains(ready)
}

/// The `reset=` value of the `slop_boot` line.
fn boot_reset(line: &str) -> Option<&str> {
    let start = line.find(" reset=")? + " reset=".len();
    let value = line[start..].split_whitespace().next()?;
    Some(value)
}

/// Why slop stopped the emulator.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Stop {
    /// The log gave its verdict.
    Verdict,
    /// The timeout ended first.
    Timeout,
}

/// What `slop emu` reports.
#[derive(Debug, PartialEq, Eq)]
enum Outcome {
    /// Ready after the last boot, then a full settle window with no new boot.
    Pass {
        restarts: usize,
    },
    Crash(String),
    /// The timeout ended first. Exit 3 even after a ready line.
    Timeout,
    /// Ctrl-C or a signal. Exit 3 even after a ready line.
    Cancelled,
    /// esp-emu ended by itself before the settle window ended.
    Ended,
}

fn outcome(verdict: Verdict, stop: Option<Stop>, cancelled: bool) -> Outcome {
    match (verdict, stop) {
        (Verdict::Crashed(line), _) => Outcome::Crash(line),
        (Verdict::Ready { restarts }, Some(Stop::Verdict)) => Outcome::Pass { restarts },
        (_, Some(Stop::Timeout)) => Outcome::Timeout,
        _ if cancelled => Outcome::Cancelled,
        _ => Outcome::Ended,
    }
}

/// Runs `slop emu`.
pub fn command(project: &Project, name: &str, timeout_s: u32) -> Result<()> {
    let board = build::board(project, name)?;
    let settings = read_settings(&project.root.join(&board.project).join(SETTINGS))?;
    let image = merged_image(&project.root, name, &board.target.to_string())?;
    let program = find()?;

    let log_rel = Path::new("out").join(format!("{name}.emu.log"));
    let log_path = project.root.join(&log_rel);
    let log =
        File::create(&log_path).with_context(|| format!("cannot write {}", log_rel.display()))?;

    // esp-emu runs in its own process group. Ctrl-C, SIGTERM and SIGHUP reach
    // only slop, which stops the group, so no emulator outlives slop.
    proc::manage();
    if let Err(e) = ctrlc::set_handler(|| proc::terminate(STOP_GRACE)) {
        eprintln!("slop: warning: cannot catch Ctrl-C ({e}). It may leave esp-emu running");
    }

    let (reader, writer) = io::pipe().context("cannot open a pipe for the emulator output")?;
    let mut cmd = Command::new(&program);
    cmd.current_dir(&project.root)
        .args(["--chip", &board.target.to_string()])
        .arg("--firmware")
        .arg(&image)
        .args(["--timeout", &format!("{}s", timeout_s + BACKSTOP_SECS)])
        .args(["--console", settings.console.arg()])
        .args(["--net", "user"])
        .stdin(Stdio::null())
        .stdout(
            writer
                .try_clone()
                .context("cannot share the emulator pipe")?,
        )
        .stderr(writer);
    for dev in &settings.i2c {
        cmd.args(["--i2c-dev", dev]);
    }

    let (events, events_rx) = mpsc::channel();
    let ready = settings.ready.clone();
    let tee = thread::spawn(move || tee(reader, log, Judge::new(&ready), events));
    let stop = Arc::new(Mutex::new(None));
    let watch = {
        let stop = Arc::clone(&stop);
        let timeout = Duration::from_secs(u64::from(timeout_s));
        thread::spawn(move || watch(&events_rx, timeout, &stop))
    };

    let started = Instant::now();
    let status = proc::status(&mut cmd);
    // The command holds the write ends of the pipe. Close them, or the tee never ends.
    drop(cmd);
    let (judge, tail) = tee
        .join()
        .map_err(|_| anyhow!("the thread that reads the emulator output panicked"))?;
    let _ = watch.join();
    let stop = *stop.lock().unwrap_or_else(|p| p.into_inner());

    let status = match status {
        Ok(status) => Some(status),
        Err(e) if proc::is_cancelled(&e) => None,
        Err(e) => return Err(proc::run_error(&e, &program, &install_hint())),
    };
    let fail = |code: Code, reason: String| {
        for line in &tail {
            eprintln!("{line}");
        }
        exit::error(
            code,
            format!("{name}: {reason}. Full log: {}", log_rel.display()),
        )
    };
    match outcome(judge.verdict(), stop, status.is_none()) {
        Outcome::Pass { restarts } => {
            let restarts = match restarts {
                0 => String::new(),
                n => format!(" after {n} requested restart(s)"),
            };
            println!(
                "slop: {name} boots in esp-emu and prints `{}`{restarts} ({:.1} s). Log: {}",
                settings.ready,
                started.elapsed().as_secs_f64(),
                log_rel.display()
            );
            println!(
                "slop: the log stops {} s after the ready line. A restart after that is not \
                 observed",
                SETTLE_READY.as_secs()
            );
            Ok(())
        }
        Outcome::Crash(line) => Err(fail(Code::Fail, format!("the image crashed: {line}"))),
        Outcome::Timeout => Err(fail(
            Code::NoVerdict,
            format!(
                "no verdict within {timeout_s} s: no `{}` that held for {} s and no crash. \
                 Pass a longer --timeout, or check `ready` in {}",
                settings.ready,
                SETTLE_READY.as_secs(),
                board.project.join(SETTINGS).display()
            ),
        )),
        Outcome::Cancelled => Err(fail(
            Code::NoVerdict,
            "esp-emu was cancelled before the verdict".to_string(),
        )),
        Outcome::Ended => Err(fail(
            Code::Fail,
            format!(
                "esp-emu ended ({}) before `{}` held for {} s",
                status.map_or_else(|| "no status".to_string(), |s| s.to_string()),
                settings.ready,
                SETTLE_READY.as_secs()
            ),
        )),
    }
}

/// Copies the emulator output to the log file, judges each line and sends
/// what changed to [`watch`]. Returns the judge and the last lines.
fn tee(
    reader: io::PipeReader,
    mut log: File,
    mut judge: Judge,
    events: mpsc::Sender<Event>,
) -> (Judge, Vec<String>) {
    let mut reader = BufReader::new(reader);
    let mut tail = std::collections::VecDeque::with_capacity(TAIL_LINES);
    let mut bytes = Vec::new();
    let mut log_ok = true;
    loop {
        bytes.clear();
        match reader.read_until(b'\n', &mut bytes) {
            Ok(0) | Err(_) => break,
            Ok(_) => {}
        }
        if log_ok && log.write_all(&bytes).is_err() {
            eprintln!("slop: warning: cannot write the emulator log");
            log_ok = false;
        }
        let line = String::from_utf8_lossy(&bytes);
        let line = line.trim_end();
        let event = judge.feed(line);
        if tail.len() == TAIL_LINES {
            tail.pop_front();
        }
        tail.push_back(line.to_string());
        if event != Event::None {
            // The watcher is gone only after the emulator ended.
            let _ = events.send(event);
        }
    }
    let _ = log.flush();
    (judge, tail.into())
}

/// Stops the emulator: a short while after the ready line or a crash, or at
/// the timeout. Returns when the emulator output ends.
fn watch(events: &mpsc::Receiver<Event>, timeout: Duration, stop: &Mutex<Option<Stop>>) {
    let deadline = Instant::now() + timeout;
    let mut settle: Option<Instant> = None;
    loop {
        let (until, why) = match settle {
            Some(at) if at < deadline => (at, Stop::Verdict),
            _ => (deadline, Stop::Timeout),
        };
        match events.recv_timeout(until.saturating_duration_since(Instant::now())) {
            Ok(Event::Ready) => settle = Some(Instant::now() + SETTLE_READY),
            Ok(Event::Crash) => {
                let at = Instant::now() + SETTLE_CRASH;
                settle = Some(settle.map_or(at, |s| s.min(at)));
            }
            Ok(Event::Restart) => settle = None,
            Ok(Event::None) => {}
            Err(RecvTimeoutError::Timeout) => {
                *stop.lock().unwrap_or_else(|p| p.into_inner()) = Some(why);
                proc::terminate(STOP_GRACE);
                return;
            }
            Err(RecvTimeoutError::Disconnected) => return,
        }
    }
}

fn read_settings(path: &Path) -> Result<Settings> {
    let text = fs::read_to_string(path).with_context(|| {
        format!(
            "cannot read {}. Add it with the console line that shows the app is up, \
             for example `ready = \"logic init\"` (AGENTS.md, `slop emu`)",
            path.display()
        )
    })?;
    parse_settings(&text).with_context(|| format!("cannot parse {}", path.display()))
}

/// The merged image that `slop build` wrote, from `out/<board>/manifest.json`.
fn merged_image(root: &Path, name: &str, target: &str) -> Result<PathBuf> {
    let out = root.join("out").join(name);
    let manifest_path = out.join("manifest.json");
    let text = fs::read_to_string(&manifest_path).with_context(|| {
        format!("no image for `{name}` in out/{name}/. Run `slop build {name}` first")
    })?;
    let manifest: serde_json::Value = serde_json::from_str(&text).with_context(|| {
        format!(
            "cannot parse {}. Run `slop build {name}` again",
            manifest_path.display()
        )
    })?;
    let Some(file) = manifest["merged"]["file"].as_str() else {
        bail!(
            "{} names no merged image. Run `slop build {name}` again",
            manifest_path.display()
        );
    };
    if manifest["target"].as_str() != Some(target) {
        bail!(
            "out/{name}/ holds an image for {}, but slop.toml says {target}. \
             Run `slop build {name}` again",
            manifest["target"].as_str().unwrap_or("an unknown chip")
        );
    }
    let image = out.join(file);
    if !image.is_file() {
        bail!("out/{name}/{file} is missing. Run `slop build {name}` again");
    }
    Ok(image)
}

fn find() -> Result<PathBuf> {
    // install.sh puts the binary there, and that folder is often not on PATH.
    let home = env::var_os("HOME").map(|home| PathBuf::from(home).join(".local/bin"));
    proc::locate(
        BIN,
        "ESP_EMU",
        env::var_os("ESP_EMU"),
        home,
        env::var_os("PATH"),
        &install_hint(),
    )
}

fn install_hint() -> String {
    format!(
        "Install esp-emu {VERSION} (AGENTS.md, Toolchain): `curl -fsSL \
         https://raw.githubusercontent.com/espressif/esp-emulator/v{VERSION}/install.sh \
         | sh -s -- --version {VERSION}`, or set ESP_EMU to the binary"
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    const BOOT: &str = "ESP-ROM:esp32c3-api1-20210207\n\
        rst:0x1 (POWERON),boot:0x8 (SPI_FAST_FLASH_BOOT)\n\
        I (30) boot: ESP-IDF v5.5.6 2nd stage bootloader\n\
        E (36) i2c.master: I2C transaction unexpected nack detected\n\
        I (210) boot: tank boot=1 reset=poweron slot=ota_0\n\
        I (250) tank: logic init, state 0\n";

    fn judge(log: &str) -> Verdict {
        let mut judge = Judge::new("logic init");
        for line in log.lines() {
            judge.feed(line);
        }
        judge.verdict()
    }

    #[test]
    fn passes_a_clean_boot_with_the_ready_line() {
        assert_eq!(judge(BOOT), Verdict::Ready { restarts: 0 });
    }

    #[test]
    fn reports_events_in_order() {
        let mut judge = Judge::new("logic init");
        let events: Vec<Event> = BOOT.lines().map(|l| judge.feed(l)).collect();
        assert_eq!(
            events,
            [
                Event::None,
                Event::None,
                Event::None,
                Event::None,
                Event::None,
                Event::Ready
            ]
        );
    }

    #[test]
    fn a_log_without_ready_or_crash_has_no_verdict() {
        let log: String = BOOT.lines().take(4).map(|l| format!("{l}\n")).collect();
        assert_eq!(judge(&log), Verdict::NotReady);
    }

    #[test]
    fn fails_a_panic_even_after_the_ready_line() {
        let log = format!("{BOOT}Guru Meditation Error: Core  0 panic'ed (LoadProhibited)\n");
        assert_eq!(
            judge(&log),
            Verdict::Crashed("Guru Meditation Error: Core  0 panic'ed (LoadProhibited)".into())
        );
    }

    #[test]
    fn fails_each_crash_pattern() {
        for line in [
            "abort() was called at PC 0x42001234 on core 0",
            "ESP_ERROR_CHECK failed: esp_err_t 0x3001 (ESP_ERR_WIFI_NOT_INIT)",
            "assert failed: xQueueSemaphoreTake queue.c:1713",
            "E (5000) task_wdt: Task watchdog got triggered.",
            "Brownout detector was triggered",
            "***ERROR*** A stack overflow in task main has been detected.",
        ] {
            let log = format!("{BOOT}{line}\n");
            assert_eq!(judge(&log), Verdict::Crashed(line.into()), "{line}");
        }
    }

    #[test]
    fn passes_a_restart_the_firmware_asked_for() {
        // After an OTA the app calls esp_restart(): the ROM says SW reset and
        // slop_boot says reset=sw. "Rebooting..." alone is not a crash.
        let second = "Rebooting...\n\
            ESP-ROM:esp32c3-api1-20210207\n\
            rst:0x3 (RTC_SW_SYS_RST),boot:0x8 (SPI_FAST_FLASH_BOOT)\n\
            I (30) boot: ESP-IDF v5.5.6 2nd stage bootloader\n\
            I (210) boot: tank boot=2 reset=sw slot=ota_1\n\
            I (250) tank: logic init, state 0\n";
        assert_eq!(
            judge(&format!("{BOOT}{second}")),
            Verdict::Ready { restarts: 1 }
        );
    }

    #[test]
    fn the_boot_line_alone_explains_a_restart() {
        // Without a ROM banner (esp-emu --skip-rom) the bootloader line starts a boot.
        let log = "I (30) boot: ESP-IDF v5.5.6 2nd stage bootloader\n\
            I (210) boot: tank boot=1 reset=poweron slot=ota_0\n\
            I (30) boot: ESP-IDF v5.5.6 2nd stage bootloader\n\
            I (210) boot: tank boot=2 reset=sw slot=ota_1\n\
            I (250) tank: logic init, state 0\n";
        assert_eq!(judge(log), Verdict::Ready { restarts: 1 });
    }

    #[test]
    fn fails_a_reboot_that_follows_a_panic() {
        let second = "Guru Meditation Error: Core  0 panic'ed (StoreProhibited)\n\
            Backtrace: 0x42001234:0x3fc90000\n\
            Rebooting...\n\
            ESP-ROM:esp32c3-api1-20210207\n\
            rst:0x3 (RTC_SW_SYS_RST),boot:0x8 (SPI_FAST_FLASH_BOOT)\n\
            I (210) boot: tank boot=2 reset=panic slot=ota_0\n\
            I (250) tank: logic init, state 0\n";
        assert_eq!(
            judge(&format!("{BOOT}{second}")),
            Verdict::Crashed("Guru Meditation Error: Core  0 panic'ed (StoreProhibited)".into())
        );
    }

    #[test]
    fn fails_a_panic_reset_reason_without_a_panic_line() {
        let second = "ESP-ROM:esp32c3-api1-20210207\n\
            I (210) boot: tank boot=2 reset=panic slot=ota_0\n\
            I (250) tank: logic init, state 0\n";
        assert_eq!(
            judge(&format!("{BOOT}{second}")),
            Verdict::Crashed("I (210) boot: tank boot=2 reset=panic slot=ota_0".into())
        );
    }

    #[test]
    fn fails_a_watchdog_reset() {
        let second = "ESP-ROM:esp32s3-20210327\n\
            rst:0x7 (TG0WDT_SYS_RST),boot:0x8 (SPI_FAST_FLASH_BOOT)\n\
            I (250) tank: logic init, state 0\n";
        assert_eq!(
            judge(&format!("{BOOT}{second}")),
            Verdict::Crashed("rst:0x7 (TG0WDT_SYS_RST),boot:0x8 (SPI_FAST_FLASH_BOOT)".into())
        );
    }

    #[test]
    fn fails_a_restart_with_no_reason() {
        let log = format!("{BOOT}{BOOT}")
            .replace("rst:0x1 (POWERON),", "")
            .replace("reset=poweron", "");
        assert!(matches!(judge(&log), Verdict::Crashed(why) if why.contains("restarted")));
    }

    #[test]
    fn a_restart_needs_the_ready_line_again() {
        let second = "ESP-ROM:esp32c3-api1-20210207\n\
            rst:0xc (RTC_SW_CPU_RST),boot:0x8 (SPI_FAST_FLASH_BOOT)\n";
        let mut judge = Judge::new("logic init");
        let mut events = Vec::new();
        for line in format!("{BOOT}{second}").lines() {
            events.push(judge.feed(line));
        }
        assert!(events.contains(&Event::Restart));
        assert_eq!(judge.verdict(), Verdict::NotReady);
    }

    /// A boot after `esp_restart()`, as after an OTA.
    const SW_BOOT: &str = "Rebooting...\n\
        ESP-ROM:esp32c3-api1-20210207\n\
        rst:0x3 (RTC_SW_SYS_RST),boot:0x8 (SPI_FAST_FLASH_BOOT)\n\
        I (30) boot: ESP-IDF v5.5.6 2nd stage bootloader\n\
        I (210) boot: tank boot=2 reset=sw slot=ota_1\n\
        I (250) tank: logic init, state 0\n";

    #[test]
    fn fails_a_restart_loop() {
        let two = format!("{BOOT}{SW_BOOT}{SW_BOOT}");
        assert_eq!(judge(&two), Verdict::Ready { restarts: 2 });
        let three = format!("{two}{SW_BOOT}");
        assert!(matches!(judge(&three), Verdict::Crashed(why) if why.starts_with("restart loop")));
    }

    #[test]
    fn fails_a_rom_sw_reset_without_a_reset_field() {
        // A C3 panic also resets with RTC_SW_SYS_RST, so the ROM line alone
        // does not make a restart a requested one.
        let second = "ESP-ROM:esp32c3-api1-20210207\n\
            rst:0x3 (RTC_SW_SYS_RST),boot:0x8 (SPI_FAST_FLASH_BOOT)\n\
            I (210) boot: tank boot=2 slot=ota_0\n\
            I (250) tank: logic init, state 0\n";
        assert!(matches!(
            judge(&format!("{BOOT}{second}")),
            Verdict::Crashed(why) if why.contains("no `reset=` reason")
        ));
    }

    #[test]
    fn fails_a_rom_sw_reset_with_reset_poweron() {
        let log = format!("{BOOT}{}", SW_BOOT.replace("reset=sw", "reset=poweron"));
        assert!(matches!(judge(&log), Verdict::Crashed(why) if why.contains("`reset=poweron`")));
    }

    #[test]
    fn fails_a_reset_sw_that_the_rom_contradicts() {
        let log = format!("{BOOT}{}", SW_BOOT.replace("RTC_SW_SYS_RST", "POWERON"));
        assert!(matches!(judge(&log), Verdict::Crashed(why) if why.contains("the ROM says")));
    }

    #[test]
    fn only_an_info_line_is_the_ready_line() {
        for line in [
            "E (250) tank: logic init failed",
            "W (250) tank: logic init slow",
            "I (30) boot: logic init in the bootloader",
            "logic init",
        ] {
            let log = BOOT.replace("I (250) tank: logic init, state 0", line);
            assert_eq!(judge(&log), Verdict::NotReady, "{line}");
        }
    }

    #[test]
    fn only_a_settled_ready_passes() {
        let ready = || Verdict::Ready { restarts: 0 };
        assert_eq!(
            outcome(ready(), Some(Stop::Verdict), true),
            Outcome::Pass { restarts: 0 }
        );
        assert_eq!(
            outcome(ready(), Some(Stop::Timeout), true),
            Outcome::Timeout
        );
        // Ctrl-C after the ready line, inside the settle window.
        assert_eq!(outcome(ready(), None, true), Outcome::Cancelled);
        assert_eq!(outcome(ready(), None, false), Outcome::Ended);
        assert_eq!(
            outcome(Verdict::Crashed("x".into()), None, true),
            Outcome::Crash("x".into())
        );
        assert_eq!(outcome(Verdict::NotReady, None, true), Outcome::Cancelled);
    }

    #[test]
    fn parses_reset_reasons() {
        assert_eq!(
            rom_reset("rst:0xc (RTC_SW_CPU_RST),boot:0x8 (SPI_FAST_FLASH_BOOT)"),
            Some("RTC_SW_CPU_RST")
        );
        assert_eq!(rom_reset("I (30) boot: no reset here"), None);
        assert_eq!(
            boot_reset("I (210) boot: tank boot=1 reset=poweron slot=ota_0"),
            Some("poweron")
        );
        assert_eq!(boot_reset("I (210) boot: tank boot=1"), None);
    }

    #[test]
    fn reads_settings_with_defaults() {
        let settings = parse_settings("ready = \"hub up\"").unwrap();
        assert_eq!(settings.console, Console::Auto);
        assert!(settings.i2c.is_empty());
        let settings =
            parse_settings("ready = \"x\"\nconsole = \"usb-jtag\"\ni2c = [\"0:0x20\"]").unwrap();
        assert_eq!(settings.console, Console::UsbJtag);
        assert_eq!(settings.i2c, ["0:0x20"]);
    }

    #[test]
    fn reads_the_committed_settings() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../firmware");
        for board in ["tank", "cistern", "controller"] {
            let path = root.join(board).join(SETTINGS);
            let settings = read_settings(&path).unwrap();
            assert_eq!(settings.ready, "logic init", "{}", path.display());
        }
    }

    #[test]
    fn rejects_bad_settings() {
        assert!(parse_settings("ready = \"x\"\nconsole = \"jtag\"").is_err());
        assert!(parse_settings("ready = \"x\"\nchip = \"esp32\"").is_err());
        assert!(parse_settings("console = \"auto\"").is_err());
        assert!(parse_settings("ready = \"  \"").is_err());
    }

    #[test]
    fn missing_image_asks_for_a_build() {
        let dir = tempfile::tempdir().unwrap();
        let err = merged_image(dir.path(), "tank", "esp32c3").unwrap_err();
        assert!(format!("{err:#}").contains("Run `slop build tank` first"));

        let out = dir.path().join("out/tank");
        fs::create_dir_all(&out).unwrap();
        fs::write(
            out.join("manifest.json"),
            r#"{"target":"esp32s3","merged":{"file":"m.bin"}}"#,
        )
        .unwrap();
        let err = merged_image(dir.path(), "tank", "esp32c3").unwrap_err();
        assert!(format!("{err:#}").contains("holds an image for esp32s3"));

        fs::write(
            out.join("manifest.json"),
            r#"{"target":"esp32c3","merged":{"file":"m.bin"}}"#,
        )
        .unwrap();
        let err = merged_image(dir.path(), "tank", "esp32c3").unwrap_err();
        assert!(format!("{err:#}").contains("out/tank/m.bin is missing"));

        fs::write(out.join("m.bin"), b"image").unwrap();
        assert_eq!(
            merged_image(dir.path(), "tank", "esp32c3").unwrap(),
            out.join("m.bin")
        );
    }
}
