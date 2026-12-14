#[path = "../src-tauri/src/git.rs"]
mod git;
fn main() {
    git::rebase::editor_entry();
    let a: Vec<String> = std::env::args().collect();
    print!("{}", git::run(&a[1], &a[2], &a[3..]).unwrap())
}
