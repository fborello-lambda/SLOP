//! The file descriptors of `slop mcp`.
//!
//! MCP frames own the real stdin and stdout. Every child process (quint,
//! idf.py, the replay program) inherits fds 0 and 1, and the pipeline code
//! prints to stdout in places. So before the server starts, [`Stdio::take`]
//! keeps private copies of the real stdin and stdout for the frames, puts
//! /dev/null on fd 0 and stderr on fd 1. Nothing else can then read a frame or
//! write into the frame stream.
//!
//! While a tool runs, [`Capturer::capture`] points fds 1 and 2 at a pipe. A
//! reader thread drains the pipe, keeps the last [`TAIL_BYTES`] for the tool
//! result, and hands each chunk to a forwarder thread that copies it to the
//! real stderr. The hand-off drops chunks when the forwarder falls behind, so
//! a client that never reads stderr cannot stall a step. Memory stays bounded
//! and nothing goes to disk.
//!
//! The private copies sit at fd 3 or above with close-on-exec set: no child
//! inherits them, so only this process can touch a frame. Fds 1 and 2 belong to
//! the whole process, so the caller must run one capture at a time.

use std::fs::File;
use std::io::{self, Read, Write};
use std::os::fd::{AsFd, OwnedFd};
use std::sync::mpsc::{self, SyncSender, TrySendError};
use std::time::Duration;

use anyhow::{Context, Result};
use rustix::io::fcntl_dupfd_cloexec;
#[cfg(target_vendor = "apple")]
use rustix::io::{FdFlags, fcntl_setfd};
#[cfg(target_vendor = "apple")]
use rustix::pipe::pipe;
#[cfg(not(target_vendor = "apple"))]
use rustix::pipe::{PipeFlags, pipe_with};
use rustix::stdio::{dup2_stderr, dup2_stdin, dup2_stdout};

/// Lowest fd number for the private copies, above the three standard ones.
const FIRST_PRIVATE_FD: i32 = 3;
/// The most output a tool result carries: the end of the log.
const TAIL_BYTES: usize = 8 * 1024;
/// Chunks waiting for the forwarder. Beyond this, chunks skip stderr.
const FORWARD_CHUNKS: usize = 64;
/// How long a capture waits for the pipe to close after the step. A grandchild
/// that outlives a kill can hold it open.
const READER_GRACE: Duration = Duration::from_secs(2);

pub struct Stdio {
    /// The real stdin, for incoming frames. Close-on-exec.
    pub frames_in: File,
    /// The real stdout, for outgoing frames. Close-on-exec.
    pub frames_out: File,
    /// The real stderr. Close-on-exec.
    stderr: OwnedFd,
}

impl Stdio {
    pub fn take() -> Result<Self> {
        let frames_in = dup(io::stdin().as_fd()).context("cannot copy stdin")?;
        let frames_out = dup(io::stdout().as_fd()).context("cannot copy stdout")?;
        let stderr = dup(io::stderr().as_fd()).context("cannot copy stderr")?;
        let null = File::open("/dev/null").context("cannot open /dev/null")?;
        io::stdout().flush().context("cannot flush stdout")?;
        dup2_stdin(&null).context("cannot move stdin to /dev/null")?;
        dup2_stdout(&stderr).context("cannot move stdout to stderr")?;
        Ok(Self {
            frames_in: frames_in.into(),
            frames_out: frames_out.into(),
            stderr,
        })
    }

    /// A handle that captures the output of one tool.
    pub fn capturer(&self) -> Result<Capturer> {
        let restore = self
            .stderr
            .try_clone()
            .context("cannot copy the stderr fd")?;
        let sink = File::from(
            self.stderr
                .try_clone()
                .context("cannot copy the stderr fd")?,
        );
        Ok(Capturer::new(restore, sink))
    }
}

/// A close-on-exec copy of `fd`, so no child process inherits it.
fn dup(fd: impl AsFd) -> io::Result<OwnedFd> {
    Ok(fcntl_dupfd_cloexec(fd, FIRST_PRIVATE_FD)?)
}

/// A close-on-exec pipe. macOS has no `pipe2`, so set CLOEXEC on both ends.
fn cloexec_pipe() -> rustix::io::Result<(OwnedFd, OwnedFd)> {
    #[cfg(not(target_vendor = "apple"))]
    {
        pipe_with(PipeFlags::CLOEXEC)
    }
    #[cfg(target_vendor = "apple")]
    {
        let (read, write) = pipe()?;
        fcntl_setfd(&read, FdFlags::CLOEXEC)?;
        fcntl_setfd(&write, FdFlags::CLOEXEC)?;
        Ok((read, write))
    }
}

/// Captures fds 1 and 2. Only one capture may run at a time.
pub struct Capturer {
    /// The real stderr: fds 1 and 2 return to it after a capture.
    restore: OwnedFd,
    /// Chunks for the forwarder thread, which writes them to `sink`.
    forward: SyncSender<Vec<u8>>,
}

impl Capturer {
    fn new(restore: OwnedFd, mut sink: impl Write + Send + 'static) -> Self {
        let (forward, chunks) = mpsc::sync_channel::<Vec<u8>>(FORWARD_CHUNKS);
        // One thread for the whole server. If stderr blocks, only it waits.
        std::thread::spawn(move || {
            for chunk in chunks {
                let _ = sink.write_all(&chunk);
            }
        });
        Self { restore, forward }
    }

    /// Runs `f` with fds 1 and 2 on a pipe. Returns the tail of the output.
    pub fn capture<T>(&self, f: impl FnOnce() -> T) -> (T, String) {
        let Ok((read, write)) = cloexec_pipe() else {
            return (f(), String::new());
        };
        let (done, log) = mpsc::channel();
        let forward = self.forward.clone();
        std::thread::spawn(move || {
            let _ = done.send(drain(File::from(read), &forward));
        });
        let value = {
            let _restore = Redirect::new(&write, &self.restore);
            // Fds 1 and 2 now hold the write end. The pipe closes when they
            // return to stderr and every child has exited.
            drop(write);
            f()
        };
        let log = log.recv_timeout(READER_GRACE).unwrap_or_else(|_| {
            "[the output is still open: a process of the step outlived it]\n".to_string()
        });
        (value, log)
    }
}

/// Reads `pipe` to the end. Forwards each chunk, and returns the tail.
fn drain(mut pipe: impl Read, forward: &SyncSender<Vec<u8>>) -> String {
    let mut tail = Tail::default();
    let mut skipped = 0usize;
    let mut buf = [0u8; 8192];
    loop {
        let n = match pipe.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => n,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(_) => break,
        };
        tail.push(&buf[..n]);
        match forward.try_send(buf[..n].to_vec()) {
            Ok(()) => {}
            Err(TrySendError::Full(_) | TrySendError::Disconnected(_)) => skipped += n,
        }
    }
    if skipped > 0 {
        let note =
            format!("[slop mcp: {skipped} bytes of step output skipped stderr, it was full]\n");
        let _ = forward.try_send(note.into_bytes());
    }
    tail.text()
}

/// The last bytes of a stream, at most twice [`TAIL_BYTES`] in memory.
#[derive(Default)]
struct Tail {
    bytes: Vec<u8>,
    cut: bool,
}

impl Tail {
    fn push(&mut self, chunk: &[u8]) {
        self.bytes.extend_from_slice(chunk);
        if self.bytes.len() > 2 * TAIL_BYTES {
            let extra = self.bytes.len() - TAIL_BYTES;
            self.bytes.drain(..extra);
            self.cut = true;
        }
    }

    fn text(&self) -> String {
        let text = String::from_utf8_lossy(&self.bytes);
        if !self.cut && text.len() <= TAIL_BYTES {
            return text.into_owned();
        }
        let mut start = text.len().saturating_sub(TAIL_BYTES);
        while !text.is_char_boundary(start) {
            start += 1;
        }
        let cut = text[start..].find('\n').map_or(start, |i| start + i + 1);
        format!("[... output cut, see stderr of slop mcp]\n{}", &text[cut..])
    }
}

/// Points fds 1 and 2 at a file until it drops, even on a panic.
struct Redirect<'a> {
    stderr: &'a OwnedFd,
}

impl<'a> Redirect<'a> {
    fn new(target: &impl AsFd, stderr: &'a OwnedFd) -> Self {
        let _ = io::stdout().flush();
        let _ = dup2_stdout(target);
        let _ = dup2_stderr(target);
        Self { stderr }
    }
}

impl Drop for Redirect<'_> {
    fn drop(&mut self) {
        let _ = io::stdout().flush();
        let _ = dup2_stdout(self.stderr);
        let _ = dup2_stderr(self.stderr);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tail_of(chunks: &[&[u8]]) -> String {
        let mut tail = Tail::default();
        for chunk in chunks {
            tail.push(chunk);
        }
        tail.text()
    }

    #[test]
    fn tail_keeps_short_output_whole() {
        assert_eq!(tail_of(&[b"one\n", b"two\n"]), "one\ntwo\n");
    }

    #[test]
    fn tail_cuts_long_output_at_a_line_start_and_stays_bounded() {
        let line = "x".repeat(99) + "\n";
        let mut tail = Tail::default();
        for _ in 0..10_000 {
            tail.push(line.as_bytes());
            assert!(tail.bytes.len() <= 2 * TAIL_BYTES);
        }
        let cut = tail.text();
        assert!(cut.starts_with("[... output cut"));
        assert!(cut.len() <= TAIL_BYTES + 64);
        assert!(cut.lines().skip(1).all(|l| l.len() == 99));
    }

    #[test]
    fn a_stalled_forwarder_skips_chunks_and_does_not_block() {
        // Nobody receives: the queue fills, and drain must still finish.
        let (forward, _chunks) = mpsc::sync_channel(1);
        let input = vec![b'a'; 1024 * 1024];
        let log = drain(input.as_slice(), &forward);
        assert!(log.starts_with("[... output cut"));
        assert!(log.len() <= TAIL_BYTES + 64);
    }
}
