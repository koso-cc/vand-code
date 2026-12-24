fn main() {
    let mut attributes = tauri_build::Attributes::new();
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows")
        && std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc")
    {
        let manifest = std::path::PathBuf::from(
            std::env::var_os("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR is set by Cargo"),
        )
        .join("windows-app-manifest.xml");
        println!("cargo:rerun-if-changed={}", manifest.display());
        println!("cargo:rustc-link-arg=/MANIFEST:EMBED");
        println!("cargo:rustc-link-arg=/MANIFESTINPUT:{}", manifest.display());
        attributes = attributes
            .windows_attributes(tauri_build::WindowsAttributes::new_without_app_manifest());
    }
    tauri_build::try_build(attributes).expect("failed to build Tauri resources");

    // On a Windows MSVC host the resource compiler can emit a raw .res file
    // even for a GNU target. GNU ld requires a COFF object at the same path.
    if std::env::var("TARGET").as_deref() == Ok("x86_64-pc-windows-gnu") {
        let dir = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap());
        let resource = dir.join("resource.lib");
        if std::fs::read(&resource).is_ok_and(|bytes| bytes.starts_with(&[0, 0, 0, 0, 32, 0, 0, 0]))
        {
            let object = dir.join("vand-resource.o");
            let status = std::process::Command::new("windres")
                .args(["-J", "res", "-O", "coff", "-F", "pe-x86-64", "-i"])
                .arg(&resource)
                .arg("-o")
                .arg(&object)
                .status()
                .expect("MinGW windres is required for the Windows GNU target");
            assert!(
                status.success(),
                "failed to convert Windows resources to COFF"
            );
            std::fs::copy(object, resource).expect("failed to install COFF resources");
        }
    }
}
