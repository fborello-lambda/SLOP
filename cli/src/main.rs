mod build;
#[allow(dead_code)] // Used by subcommands ported in later issues.
mod config;
mod devices;
mod emu;
#[allow(dead_code)] // Used by subcommands ported in later issues.
mod exit;
mod generate;
mod larp;
mod ota;
#[allow(dead_code)] // Used by subcommands ported in later issues.
mod proc;
mod prove;
mod quint;
mod replay;

use std::path::PathBuf;
use std::process::ExitCode;

use anyhow::Result;
use clap::{Args, Parser, Subcommand};

use config::QuintSettings;

#[derive(Parser)]
#[command(name = "slop", version, about = "Spec, Logic, Observe, Prove")]
pub struct Cli {
    /// System spec to use instead of the one in slop.toml
    #[arg(long, global = true, value_name = "FILE")]
    pub spec: Option<PathBuf>,

    /// Manifest to read [default: the nearest slop.toml in this or a parent directory]
    #[arg(long, global = true, value_name = "FILE")]
    pub config: Option<PathBuf>,

    #[command(subcommand)]
    pub command: Cmd,
}

#[derive(Subcommand)]
pub enum Cmd {
    /// Typecheck the spec, run its tests and check the invariant
    Check {
        #[command(flatten)]
        run: RunArgs,
        /// Show the full Quint output
        #[arg(short, long)]
        verbose: bool,
    },
    /// Write a trace that violates the invariant, and its LARP script, to quint/traces/
    Trace {
        #[command(flatten)]
        run: RunArgs,
        /// Write only the LARP script of this ITF trace, from the spec that made it
        #[arg(long, value_name = "ITF", conflicts_with_all = ["max_samples", "max_steps", "seed", "out"])]
        itf: Option<PathBuf>,
        /// Write the ITF trace to this path [default: quint/traces/<spec name>.itf.json]
        #[arg(long, value_name = "FILE")]
        out: Option<PathBuf>,
    },
    /// Prove an invariant with Lean through Quint's Veil backend (beta)
    Prove {
        /// Invariant to prove [default: prove.invariant or invariant in slop.toml]
        #[arg(long, value_name = "NAME")]
        invariant: Option<String>,
        /// Lean proof file checked with `quint verify --backend=veil --proofs`
        #[arg(long, value_name = "FILE")]
        proofs: Option<PathBuf>,
        /// Check `--inductive-invariant` with Veil's SMT backend (ignores prove.proofs)
        #[arg(long)]
        inductive: bool,
        /// Search for an inductive invariant with Veil `#updr` (`--synthesize-invariant`)
        #[arg(long)]
        synthesize: bool,
    },
    /// Check a custom KiCad board (ERC, DRC, parity, SVG export)
    Hw {
        #[command(subcommand)]
        command: HwCmd,
    },
    /// Write the logic of every node, the plant model and the diagrams
    Gen {
        /// Generate one node only
        #[arg(long, value_name = "NODE")]
        node: Option<String>,
        /// Fail if a committed generated file is stale
        #[arg(long)]
        check: bool,
    },
    /// Build the firmware of a node or the bench, and copy the images to out/<node>/
    Build {
        #[arg(value_name = "NODE|bench")]
        target: String,
        /// Print the manifest, or the build errors, as one JSON object on stdout
        #[arg(long)]
        json: bool,
    },
    /// Boot the image in out/<node>/ in esp-emu and check that the app comes up
    Emu {
        #[arg(value_name = "NODE|bench")]
        target: String,
        /// Seconds to wait for the ready line in emu.toml
        #[arg(long, default_value_t = 60)]
        timeout: u32,
    },
    /// List serial ports and chip IDs
    Devices {
        /// Print discovered devices as JSON
        #[arg(long)]
        json: bool,
    },
    /// Replay a trace on the node logic
    Replay {
        #[command(subcommand)]
        command: ReplayCmd,
    },
    /// Replay a trace on the real boards through the bench
    Larp {
        /// LARP script, or the ITF trace next to it
        trace: PathBuf,
        /// Serial port of the bench board
        #[arg(long, value_name = "PORT")]
        bench: String,
    },
    /// Send an app image to a node over its console port, into the running app
    Ota {
        /// Node name from slop.toml
        node: String,
        /// Serial port of the node, best a /dev/serial/by-id path
        #[arg(long, value_name = "PORT")]
        port: String,
        /// App image: the app .bin from the build, not merged.bin
        image: PathBuf,
        /// Print the board's log lines to stderr during the transfer
        #[arg(long)]
        log: bool,
    },
    /// Sign or verify the test report of one board
    Report {
        #[command(subcommand)]
        command: ReportCmd,
    },
    /// Serve the pipeline steps as MCP tools on stdio
    Mcp,
}

#[derive(Subcommand)]
pub enum HwCmd {
    /// Run KiCad ERC, DRC with schematic/PCB parity, and export SVGs
    Check {
        #[arg(value_name = "NODE")]
        node: String,
    },
}

#[derive(Subcommand)]
pub enum ReplayCmd {
    /// Run the trace on the node logic, built for this computer
    Host {
        trace: PathBuf,
        #[arg(long, value_name = "NODE")]
        node: String,
    },
}

#[derive(Subcommand)]
pub enum ReportCmd {
    /// Write and sign the report of one board
    Sign {
        #[arg(long, value_name = "NODE")]
        node: String,
    },
    /// Check a signed report
    Verify,
}

#[derive(Args)]
pub struct RunArgs {
    /// Simulation runs [default: quint.max_samples in slop.toml, else 10000]
    #[arg(long, value_name = "N", value_parser = clap::value_parser!(u32).range(1..))]
    pub max_samples: Option<u32>,
    /// Steps per run. Cover every timeout in the spec [default: quint.max_steps in slop.toml, else 100]
    #[arg(long, value_name = "N", value_parser = clap::value_parser!(u32).range(1..))]
    pub max_steps: Option<u32>,
    /// Random seed for simulation [default: quint.seed in slop.toml, else 1]
    #[arg(long, value_name = "N", value_parser = clap::value_parser!(u64).range(1..))]
    pub seed: Option<u64>,
}

impl RunArgs {
    pub fn settings(&self, base: QuintSettings) -> QuintSettings {
        QuintSettings {
            max_samples: self.max_samples.unwrap_or(base.max_samples),
            max_steps: self.max_steps.unwrap_or(base.max_steps),
            seed: self.seed.unwrap_or(base.seed),
        }
    }
}

fn main() -> ExitCode {
    let cli = Cli::parse();
    match run(&cli) {
        Ok(()) => exit::Code::Ok.into(),
        Err(err) => {
            eprintln!("error: {err:#}");
            exit::code(&err).into()
        }
    }
}

fn run(cli: &Cli) -> Result<()> {
    // Each slice replaces its stub arm with `<module>::run(...)`.
    match &cli.command {
        Cmd::Check { run, verbose } => {
            quint::run_check(cli.config.as_deref(), cli.spec.as_deref(), run, *verbose)
        }
        Cmd::Trace {
            run,
            itf: None,
            out,
        } => larp::script::run_trace(
            cli.config.as_deref(),
            cli.spec.as_deref(),
            run,
            out.as_deref(),
        ),
        Cmd::Trace { itf: Some(itf), .. } => {
            larp::script::run_itf(cli.config.as_deref(), cli.spec.as_deref(), itf)
        }
        Cmd::Prove {
            invariant,
            proofs,
            inductive,
            synthesize,
        } => prove::run(&prove::ProveArgs {
            config: cli.config.as_deref(),
            spec: cli.spec.as_deref(),
            invariant: invariant.as_deref(),
            proofs: proofs.as_deref(),
            inductive: *inductive,
            synthesize: *synthesize,
        }),
        Cmd::Hw { .. } => Err(exit::not_implemented()),
        Cmd::Gen { node, check } => generate::run_cli(
            cli.config.as_deref(),
            cli.spec.as_deref(),
            node.as_deref(),
            *check,
        ),
        Cmd::Build { target, json } => build::command(
            &config::Project::load(cli.config.as_deref())?,
            cli.spec.as_deref(),
            target,
            if *json {
                build::Output::Json
            } else {
                build::Output::Text
            },
        ),
        Cmd::Emu { target, timeout } => emu::command(
            &config::Project::load(cli.config.as_deref())?,
            target,
            *timeout,
        ),
        Cmd::Devices { json } => devices::run(cli.config.as_deref(), *json),
        Cmd::Replay { command } => match command {
            ReplayCmd::Host { trace, node } => {
                replay::run_cli(cli.config.as_deref(), cli.spec.as_deref(), trace, node)
            }
        },
        Cmd::Larp { .. } => Err(exit::not_implemented()),
        Cmd::Ota {
            node,
            port,
            image,
            log,
        } => ota::command(
            &config::Project::load(cli.config.as_deref())?,
            node,
            port,
            image,
            *log,
        ),
        Cmd::Report { .. } => Err(exit::not_implemented()),
        Cmd::Mcp => Err(exit::not_implemented()),
    }
}

#[cfg(test)]
mod tests {
    use clap::CommandFactory;

    use super::Cli;

    #[test]
    fn cli_definition_is_valid() {
        Cli::command().debug_assert();
    }
}
