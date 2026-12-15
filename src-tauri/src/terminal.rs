use serde_json::{json, Value};
use std::{collections::HashMap, sync::Mutex};

type Result<T> = std::result::Result<T, String>;
#[derive(Default)]
pub(crate) struct Terminals(Mutex<Registry>);
#[derive(Default)]
struct Registry {
    next: u32,
    sessions: HashMap<u32, (String, pty::Session)>,
}

impl Terminals {
    pub(crate) fn close_window(&self, owner: &str) {
        if let Ok(mut r) = self.0.lock() {
            r.sessions.retain(|_, (label, _)| label != owner);
        }
    }
}

#[tauri::command]
pub(crate) fn terminal_open(
    path: String,
    window: tauri::WebviewWindow,
    state: tauri::State<Terminals>,
) -> Result<Value> {
    let root = crate::git::run(&path, "root", &[])?;
    let root = root.strip_suffix('\n').unwrap_or(&root);
    let mut r = state.0.lock().map_err(|_| "Terminal unavailable")?;
    if r.sessions.len() >= 8 {
        return Err("Close a terminal before opening another (8 maximum).".into());
    }
    let (session, shell) = pty::Session::open(std::path::Path::new(root))?;
    r.next = r.next.checked_add(1).ok_or("Terminal ID limit reached")?;
    let id = r.next;
    r.sessions.insert(id, (window.label().into(), session));
    Ok(json!({ "id": id, "shell": shell }))
}

#[tauri::command]
pub(crate) fn terminal_io(
    id: u32,
    op: String,
    bytes: Option<Vec<u8>>,
    rows: Option<u16>,
    cols: Option<u16>,
    window: tauri::WebviewWindow,
    state: tauri::State<Terminals>,
) -> Result<Value> {
    let mut r = state.0.lock().map_err(|_| "Terminal unavailable")?;
    let (_, session) = r
        .sessions
        .get_mut(&id)
        .filter(|(label, _)| label == window.label())
        .ok_or("Terminal session not found")?;
    match (op.as_str(), bytes, rows, cols) {
        ("read", None, None, None) => session.read(),
        ("write", Some(bytes), None, None) if bytes.len() <= 8192 => {
            Ok(json!(session.write(&bytes)?))
        }
        ("resize", None, Some(rows @ 2..=500), Some(cols @ 2..=1000)) => {
            session.resize(rows, cols)?;
            Ok(Value::Null)
        }
        ("close", None, None, None) => {
            r.sessions.remove(&id);
            Ok(Value::Null)
        }
        _ => Err("Invalid terminal operation".into()),
    }
}

#[cfg(unix)]
mod pty {
    use super::*;
    use std::{
        fs::File,
        io::{self, Read, Write},
        os::unix::{
            io::{AsRawFd, FromRawFd},
            process::CommandExt,
        },
        path::{Path, PathBuf},
        process::{Child, Command},
    };

    pub(super) struct Session {
        master: File,
        child: Child,
    }
    fn err(e: io::Error) -> String {
        e.to_string()
    }
    fn later(e: &io::Error) -> bool {
        matches!(
            e.kind(),
            io::ErrorKind::WouldBlock | io::ErrorKind::Interrupted
        )
    }

    impl Session {
        pub(super) fn open(root: &Path) -> Result<(Self, String)> {
            let shell = std::env::var_os("SHELL")
                .map(PathBuf::from)
                .filter(|p| p.is_absolute() && p.is_file())
                .unwrap_or_else(|| PathBuf::from("/bin/sh"));
            Self::start(root, &shell)
        }

        fn start(root: &Path, shell: &Path) -> Result<(Self, String)> {
            let (mut master, mut slave) = (-1, -1);
            let size = libc::winsize {
                ws_row: 24,
                ws_col: 80,
                ws_xpixel: 0,
                ws_ypixel: 0,
            };
            // openpty initializes both descriptors on success; own them immediately.
            if unsafe {
                libc::openpty(
                    &mut master,
                    &mut slave,
                    std::ptr::null_mut(),
                    std::ptr::null(),
                    &size,
                )
            } == -1
            {
                return Err(err(io::Error::last_os_error()));
            }
            let (master, slave) = unsafe { (File::from_raw_fd(master), File::from_raw_fd(slave)) };
            for fd in [master.as_raw_fd(), slave.as_raw_fd()] {
                if unsafe { libc::fcntl(fd, libc::F_SETFD, libc::FD_CLOEXEC) } == -1 {
                    return Err(err(io::Error::last_os_error()));
                }
            }
            let fd = master.as_raw_fd();
            let flags = unsafe { libc::fcntl(fd, libc::F_GETFL) };
            if flags == -1
                || unsafe { libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK) } == -1
            {
                return Err(err(io::Error::last_os_error()));
            }
            let mut command = Command::new(shell);
            command
                .arg("-i")
                .current_dir(root)
                .env("TERM", "xterm-256color")
                .env("COLORTERM", "truecolor")
                .stdin(slave.try_clone().map_err(err)?)
                .stdout(slave.try_clone().map_err(err)?)
                .stderr(slave);
            // The child gets an independent session and its own controlling tty.
            unsafe {
                command.pre_exec(|| {
                    if libc::setsid() == -1 || libc::ioctl(0, libc::TIOCSCTTY, 0) == -1 {
                        return Err(io::Error::last_os_error());
                    }
                    Ok(())
                });
            }
            let child = command.spawn().map_err(err)?;
            let name = shell
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned();
            Ok((Self { master, child }, name))
        }
        pub(super) fn read(&mut self) -> Result<Value> {
            let mut buf = [0u8; 16384];
            let n = match self.master.read(&mut buf) {
                Ok(n) => n,
                Err(e) if later(&e) || e.raw_os_error() == Some(libc::EIO) => 0,
                Err(e) => return Err(err(e)),
            };
            let done = n == 0 && self.child.try_wait().map_err(err)?.is_some();
            Ok(json!({ "bytes": &buf[..n], "done": done }))
        }
        pub(super) fn write(&mut self, bytes: &[u8]) -> Result<usize> {
            match self.master.write(bytes) {
                Ok(n) => Ok(n),
                Err(e) if later(&e) => Ok(0),
                Err(e) => Err(err(e)),
            }
        }
        pub(super) fn resize(&mut self, rows: u16, cols: u16) -> Result<()> {
            let size = libc::winsize {
                ws_row: rows,
                ws_col: cols,
                ws_xpixel: 0,
                ws_ypixel: 0,
            };
            if unsafe { libc::ioctl(self.master.as_raw_fd(), libc::TIOCSWINSZ, &size) } == -1 {
                return Err(err(io::Error::last_os_error()));
            }
            Ok(())
        }
    }
    impl Drop for Session {
        fn drop(&mut self) {
            if matches!(self.child.try_wait(), Ok(None)) {
                // This session leader is ours and hasn't been reaped, so its PID can't be reused.
                unsafe {
                    libc::kill(-(self.child.id() as libc::pid_t), libc::SIGHUP);
                }
                let _ = self.child.kill();
            }
            let _ = self.child.wait();
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use std::{
            thread,
            time::{Duration, Instant},
        };

        #[test]
        fn pty_has_interactive_io_root_and_resize() {
            let dir = std::env::current_dir().unwrap();
            let (mut s, _) = Session::start(&dir, Path::new("/bin/sh")).unwrap();
            s.resize(31, 97).unwrap();
            let input = b"test -t 0 && stty size; pwd; printf 'end%s\\n' marker\n";
            assert_eq!(s.write(input).unwrap(), input.len());
            let deadline = Instant::now() + Duration::from_secs(3);
            let mut data = Vec::new();
            while Instant::now() < deadline {
                let part = s.read().unwrap();
                data.extend(
                    part["bytes"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .map(|b| b.as_u64().unwrap() as u8),
                );
                if data.windows(9).any(|b| b == b"endmarker") {
                    break;
                }
                thread::sleep(Duration::from_millis(12));
            }
            let text = String::from_utf8_lossy(&data);
            assert!(
                text.contains("endmarker")
                    && text.contains("31 97")
                    && text.contains(dir.to_str().unwrap()),
                "{text:?}"
            );
            let pid = s.child.id() as libc::pid_t;
            drop(s);
            assert_eq!(unsafe { libc::kill(pid, 0) }, -1);
        }
    }
}

#[cfg(not(unix))]
mod pty {
    use super::*;
    pub(super) struct Session;
    fn unavailable() -> String {
        "Embedded terminal is not available on this platform yet.".into()
    }
    impl Session {
        pub(super) fn open(_: &std::path::Path) -> Result<(Self, String)> {
            Err(unavailable())
        }
        pub(super) fn read(&mut self) -> Result<Value> {
            Err(unavailable())
        }
        pub(super) fn write(&mut self, _: &[u8]) -> Result<usize> {
            Err(unavailable())
        }
        pub(super) fn resize(&mut self, _: u16, _: u16) -> Result<()> {
            Err(unavailable())
        }
    }
}
