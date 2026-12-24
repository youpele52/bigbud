fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rerun-if-changed=src/network.m");
        cc::Build::new()
            .file("src/network.m")
            .flag("-fobjc-arc")
            .flag("-fblocks")
            .compile("maintenance_path");
        println!("cargo:rustc-link-lib=framework=Network");
        println!("cargo:rustc-link-lib=framework=Foundation");
    }
}
