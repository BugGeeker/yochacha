"""Build a disposable release binary with identical probes on either revision."""

import pathlib
import shutil
import subprocess
import argparse
import tempfile

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("name", choices=["base", "final", "writes"])
parser.add_argument("--source", type=pathlib.Path, default=pathlib.Path.cwd())
args = parser.parse_args()
root = args.source.resolve()
dest = pathlib.Path.cwd() / "target/backup-perf"
dest.mkdir(parents=True, exist_ok=True)
with tempfile.TemporaryDirectory(dir=dest) as temp:
    work = pathlib.Path(temp)
    for name in (
        "Cargo.toml",
        "Cargo.lock",
        "apps/api/Cargo.toml",
        "apps/web/src/messages.json",
    ):
        (work / name).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy(root / name, work / name)
    for name in ("apps/api/src", "apps/api/migrations", "crates"):
        shutil.copytree(root / name, work / name)

    def patch(file, old, new):
        path = work / file
        source = path.read_text()
        if source.count(old) != 1:
            raise ValueError(f"Probe no longer matches {path}: {old}")
        path.write_text(source.replace(old, new))

    backup = "apps/api/src/backup/"
    archive = backup + "archive.rs"
    export = backup + "export.rs"
    control = backup + "control.rs"
    layout = "crates/storage/src/layout.rs"
    patch(
        control,
        "impl Control {",
        """
pub(super) static PROGRESS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
impl Control {""",
    )
    patch(
        control,
        'sqlx::query("UPDATE tasks SET phase=?,',
        """
        if phase=="packing" && done>0 { PROGRESS.fetch_add(1,Ordering::Relaxed); }
        sqlx::query("UPDATE tasks SET phase=?,""",
    )
    patch(
        layout,
        "const PREFIX: usize",
        """
static COPIES: std::sync::atomic::AtomicU64=std::sync::atomic::AtomicU64::new(0);
impl Store { pub fn copies()->u64 { COPIES.swap(0,std::sync::atomic::Ordering::Relaxed) } }
const PREFIX: usize""",
    )
    link = (
        "link(src, name, dst)"
        if "snapshot_batch" in (work / layout).read_text()
        else "link(src, name, &dst)"
    )
    patch(
        layout,
        "if " + link + ".is_err() {",
        """
        static FORCE: std::sync::LazyLock<bool>=std::sync::LazyLock::new(||std::env::var_os("BENCH_COPY").is_some());
        if *FORCE || """
        + link
        + """.is_err() {
            COPIES.fetch_add(1,std::sync::atomic::Ordering::Relaxed);""",
    )
    patch(
        archive,
        "let mut snap = snapshot(",
        "let started=std::time::Instant::now(); let mut snap = snapshot(",
    )
    patch(
        archive,
        "snap.manifest.encrypted =",
        "let snapshot_us=started.elapsed().as_micros(); snap.manifest.encrypted =",
    )
    blocking = "Ok((out, done))" in (work / archive).read_text()
    codec = "    let mut codec = Codec::new(pass, salt).await?;\n    "
    following = "app.backup" if blocking else "codec"
    patch(
        archive,
        codec + following,
        "    let derive_start=std::time::Instant::now();\n"
        + codec
        + "let derive_us=derive_start.elapsed().as_micros();\n    "
        + following,
    )
    patch(
        archive,
        'app.backup.progress(task, "packing", 0, total).await?;',
        """
    let pack_start=std::time::Instant::now();
    eprintln!("BENCH snapshot={} derive={} input={} copies={}", snapshot_us,derive_us,total,Store::copies());
    app.backup.progress(task, "packing", 0, total).await?;""",
    )
    end = "Ok((out, done))" if blocking else "Ok(done)"
    patch(
        archive,
        end,
        'eprintln!("BENCH pack={} writes={}",pack_start.elapsed().as_micros(),super::control::PROGRESS.swap(0,std::sync::atomic::Ordering::Relaxed));'
        + end,
    )
    patch(
        archive,
        "// TempDir drops",
        "let clean=std::time::Instant::now(); // TempDir drops",
    )
    patch(
        archive,
        "\n    result\n}",
        '\n    eprintln!("BENCH cleanup={}",clean.elapsed().as_micros()); result\n}',
    )
    create = (
        "let file = File::create_new" if blocking else "let mut file = File::create_new"
    )
    patch(export, create, "let started=std::time::Instant::now(); " + create)
    patch(
        export,
        "file.sync_all().await?;",
        "let sync=std::time::Instant::now(); file.sync_all().await?; let publish=std::time::Instant::now();",
    )
    patch(
        export,
        'c.progress(&task, "ready", n, n).await',
        """c.progress(&task, "ready", n, n).await?;
        eprintln!("BENCH sync={} publish={} elapsed={} output={}",publish.duration_since(sync).as_micros(),publish.elapsed().as_micros(),started.elapsed().as_micros(),n); Ok(())""",
    )
    if args.name == "writes":
        # Auxiliary run only. Count calls below the Rust output buffer.
        patch(
            archive,
            "let mut out = out;",
            """
            struct Count<W>(W, u64);
            impl<W: Write> Write for Count<W> {
                fn write(&mut self, b: &[u8]) -> std::io::Result<usize> {
                    self.1 += 1;
                    self.0.write(b)
                }
                fn flush(&mut self) -> std::io::Result<()> { self.0.flush() }
            }
            let mut out = Count(out, 0);
            """,
        )
        patch(
            archive,
            "Ok((out, done))",
            'eprintln!("BENCH output_writes={} frames={}",out.1,codec.index); Ok((out.0, done))',
        )
    subprocess.run(
        [
            "cargo",
            "build",
            "--locked",
            "--release",
            "--bin",
            "yochacha",
            "--target-dir",
            str(dest / "cargo"),
        ],
        cwd=work,
        check=True,
    )
    shutil.copy(dest / "cargo/release/yochacha", dest / args.name)
