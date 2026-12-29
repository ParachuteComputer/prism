fn main() {
    // The page is built into the program, so a new page means a new program.
    println!("cargo:rerun-if-changed=../dist");
    tauri_build::build()
}
