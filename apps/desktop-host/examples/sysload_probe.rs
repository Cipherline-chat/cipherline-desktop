//! Prints what the Next diagnostics now report about the machine, then two `host:load` rows. Run on Windows:
//! `cargo run --example sysload_probe`.
fn main() {
    println!("{}", cl_host::sysload::static_info());
    cl_host::sysload::set_live(true, |line| println!("host:load {line}"));
    std::thread::sleep(std::time::Duration::from_secs(11));
    cl_host::sysload::set_live(false, |_| {});
}
