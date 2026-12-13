//! Records the target triple, so `slop replay host` can ask the `cc` crate for
//! the C compiler of this computer. Cargo gives `TARGET` only to build scripts.

fn main() {
    let target = std::env::var("TARGET").expect("cargo sets TARGET for build scripts");
    println!("cargo:rustc-env=SLOP_HOST_TARGET={target}");
    println!("cargo:rerun-if-changed=build.rs");
}
