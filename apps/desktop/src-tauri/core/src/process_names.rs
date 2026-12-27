//! The name of every program and thread on the machine, and nothing else.
//!
//! A profile save looks for a running game before each file it writes, so a
//! look has to cost next to nothing. Nothing is remembered from one look to the
//! next: a program can take another name under the same number at any time.

use std::sync::{Condvar, Mutex, MutexGuard, PoisonError};

/// The only entry when the list can't be read. Anything could be running then,
/// so it counts as every program `process_lock` looks for.
pub(crate) const UNREADABLE: &str = "unreadable process list";

/// Everything running now. Files written side by side share a look, but only
/// one that began after each of them asked.
pub(crate) fn names() -> Vec<String> {
    static LOOKS: SharedLooks = SharedLooks::new();
    LOOKS.names(read_names)
}

struct SharedLooks {
    state: Mutex<Looks>,
    ended: Condvar,
}

struct Looks {
    begun: u64,
    looking: bool,
    /// The last look that ended, and what it found.
    last: u64,
    names: Vec<String>,
}

impl SharedLooks {
    const fn new() -> Self {
        Self {
            state: Mutex::new(Looks {
                begun: 0,
                looking: false,
                last: 0,
                names: Vec::new(),
            }),
            ended: Condvar::new(),
        }
    }

    fn state(&self) -> MutexGuard<'_, Looks> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn names(&self, look: impl FnOnce() -> Vec<String>) -> Vec<String> {
        let mut state = self.state();
        // One that is already going on may have passed the game's place.
        let wanted = state.begun + 1;
        while state.last < wanted {
            if state.looking {
                state = self
                    .ended
                    .wait(state)
                    .unwrap_or_else(PoisonError::into_inner);
                continue;
            }
            state.looking = true;
            state.begun += 1;
            let number = state.begun;
            drop(state);
            let turn = Turn(self);
            let names = look();
            let mut state = self.state();
            state.last = number;
            state.names.clone_from(&names);
            drop(state);
            drop(turn);
            return names;
        }
        state.names.clone()
    }
}

/// Lets the next look begin, also after one that panicked.
struct Turn<'a>(&'a SharedLooks);

impl Drop for Turn<'_> {
    fn drop(&mut self) {
        self.0.state().looking = false;
        self.0.ended.notify_all();
    }
}

#[cfg(any(target_os = "linux", windows))]
use platform::names as read_names;

/// What sysinfo lists when asked for no details. The other readers here must
/// find everything it finds.
#[cfg(any(test, not(any(target_os = "linux", windows))))]
pub(crate) fn sysinfo_names() -> Vec<String> {
    use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System};
    let mut sys = System::new().expect("sysinfo supports this platform");
    sys.refresh_processes_specifics(ProcessesToUpdate::All, true, ProcessRefreshKind::nothing());
    sys.processes()
        .values()
        .map(|process| process.name().to_string_lossy().into_owned())
        .collect()
}

#[cfg(not(any(target_os = "linux", windows)))]
use sysinfo_names as read_names;

#[cfg(target_os = "linux")]
mod platform {
    use std::fs::{self, File};
    use std::io::Read;
    use std::os::unix::fs::MetadataExt;
    use std::path::Path;
    use std::sync::atomic::{AtomicUsize, Ordering};

    const MAX_WORKERS: usize = 6;
    const PROCESSES_PER_TURN: usize = 8;

    pub(crate) fn names() -> Vec<String> {
        names_below(Path::new("/proc"))
    }

    /// Threads count as well: TF2 gives its own main thread another name, and
    /// then only the threads it started earlier still carry the program's.
    pub(super) fn names_below(proc: &Path) -> Vec<String> {
        let processes = numbered_dirs(proc);
        if processes.is_empty() {
            return vec![super::UNREADABLE.into()];
        }
        let next = AtomicUsize::new(0);
        let work = || {
            let mut names = Vec::new();
            loop {
                let from = next.fetch_add(PROCESSES_PER_TURN, Ordering::Relaxed);
                let Some(rest) = processes.get(from..) else {
                    return names;
                };
                for process in rest.iter().take(PROCESSES_PER_TURN) {
                    add_process(proc, process, &mut names);
                }
            }
        };
        let workers = std::thread::available_parallelism()
            .map_or(1, |count| count.get())
            .min(MAX_WORKERS)
            .min(processes.len() / PROCESSES_PER_TURN + 1);
        std::thread::scope(|scope| {
            // A thread that cannot start leaves its share to the others.
            let others: Vec<_> = (1..workers)
                .filter_map(|_| std::thread::Builder::new().spawn_scoped(scope, work).ok())
                .collect();
            let mut names = work();
            for other in others {
                match other.join() {
                    Ok(found) => names.extend(found),
                    Err(panic) => std::panic::resume_unwind(panic),
                }
            }
            names
        })
    }

    fn numbered_dirs(dir: &Path) -> Vec<String> {
        let Ok(entries) = fs::read_dir(dir) else {
            return Vec::new();
        };
        entries
            .flatten()
            .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
            .filter_map(|entry| entry.file_name().into_string().ok())
            .filter(|name| name.bytes().all(|byte| byte.is_ascii_digit()))
            .collect()
    }

    fn add_process(proc: &Path, process: &str, names: &mut Vec<String>) {
        let dir = proc.join(process);
        names.extend(name_in(&dir));
        let tasks = dir.join("task");
        // A folder has two links and one for each folder in it, so here the
        // process has no other thread.
        if fs::metadata(&tasks).is_ok_and(|tasks| tasks.nlink() == 3) {
            return;
        }
        for task in numbered_dirs(&tasks) {
            // The first thread is the process itself.
            if task != process {
                names.extend(name_in(&tasks.join(task)));
            }
        }
    }

    /// `comm` holds the same name as `stat` and is far cheaper for the kernel
    /// to make. `stat` still answers where only `comm` is refused.
    fn name_in(dir: &Path) -> Option<String> {
        if let Some(line) = read_line(&dir.join("comm")) {
            return Some(line);
        }
        let stat = fs::read(dir.join("stat")).ok()?;
        let open = stat.iter().position(|&byte| byte == b'(')?;
        let close = stat.iter().rposition(|&byte| byte == b')')?;
        let name = stat.get(open + 1..close)?;
        Some(String::from_utf8_lossy(name).into_owned())
    }

    fn read_line(path: &Path) -> Option<String> {
        // The kernel cuts names at 15 bytes, or 63 for its own workers.
        let mut line = [0u8; 256];
        let read = File::open(path).ok()?.read(&mut line).ok()?;
        let name = line[..read].strip_suffix(b"\n")?;
        Some(String::from_utf8_lossy(name).into_owned())
    }
}

#[cfg(windows)]
mod platform {
    use windows::core::Owned;
    use windows::Win32::Foundation::ERROR_NO_MORE_FILES;
    use windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };

    /// One snapshot already carries every program's file name; none is opened.
    pub(crate) fn names() -> Vec<String> {
        let mut names = Vec::new();
        // SAFETY: the snapshot handle is closed once, when `snapshot` drops.
        let snapshot = match unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) } {
            Ok(handle) => unsafe { Owned::new(handle) },
            Err(_) => return vec![super::UNREADABLE.into()],
        };
        let mut entry = PROCESSENTRY32W {
            dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        // SAFETY: `entry` outlives both calls and states its own size.
        let mut more = unsafe { Process32FirstW(*snapshot, &mut entry) };
        while more.is_ok() {
            let end = entry
                .szExeFile
                .iter()
                .position(|&unit| unit == 0)
                .unwrap_or(entry.szExeFile.len());
            names.push(String::from_utf16_lossy(&entry.szExeFile[..end]));
            // SAFETY: as above.
            more = unsafe { Process32NextW(*snapshot, &mut entry) };
        }
        // Any other error cut the list short.
        let complete = more.is_err_and(|error| error.code() == ERROR_NO_MORE_FILES.to_hresult());
        if !complete || names.is_empty() {
            return vec![super::UNREADABLE.into()];
        }
        names
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::Barrier;

    #[test]
    fn a_shared_look_began_after_everyone_who_gets_it_asked() {
        let looks = SharedLooks::new();
        let clock = AtomicU64::new(0);
        let count = AtomicU64::new(0);
        std::thread::scope(|scope| {
            for _ in 0..8 {
                scope.spawn(|| {
                    for _ in 0..200 {
                        let asked = clock.fetch_add(1, Ordering::SeqCst);
                        let names = looks.names(|| {
                            count.fetch_add(1, Ordering::SeqCst);
                            let began = clock.fetch_add(1, Ordering::SeqCst);
                            std::thread::sleep(std::time::Duration::from_micros(200));
                            vec![began.to_string()]
                        });
                        assert!(names[0].parse::<u64>().unwrap() > asked);
                    }
                });
            }
        });
        assert!(count.load(Ordering::SeqCst) < 1600 / 2);
    }

    #[test]
    fn a_look_that_is_already_going_on_is_not_used() {
        let looks = SharedLooks::new();
        let (looking, asked) = (Barrier::new(2), Barrier::new(2));
        std::thread::scope(|scope| {
            scope.spawn(|| {
                looks.names(|| {
                    looking.wait();
                    asked.wait();
                    std::thread::sleep(std::time::Duration::from_millis(20));
                    vec!["before".into()]
                })
            });
            looking.wait();
            let late = scope.spawn(|| {
                asked.wait();
                looks.names(|| vec!["the game".into()])
            });
            assert_eq!(late.join().unwrap(), ["the game"]);
        });
    }

    #[test]
    fn a_look_that_panics_does_not_stop_the_next_one() {
        let looks = SharedLooks::new();
        let failed = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            looks.names(|| panic!("no list"))
        }));
        assert!(failed.is_err());
        assert_eq!(looks.names(|| vec!["next".into()]), ["next"]);
    }

    /// What a look has to answer, from the names it found.
    #[cfg(target_os = "linux")]
    fn answers(names: &[String]) -> [bool; 3] {
        use crate::process_lock::{deadlock_running_among, steam_running_among, tf2_running_among};
        [
            tf2_running_among(names),
            deadlock_running_among(names),
            steam_running_among(names),
        ]
    }

    #[cfg(target_os = "linux")]
    fn both() -> [Vec<String>; 2] {
        [names(), sysinfo_names()]
    }

    /// Programs of this test only, so no real game name ever runs here.
    #[cfg(target_os = "linux")]
    fn unique(tail: &str) -> String {
        format!("{}{tail}", &crate::hash::random_token()[..6])
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn a_look_finds_the_same_programs_and_threads_as_sysinfo() {
        use std::os::unix::process::CommandExt;
        use std::process::{Command, Stdio};
        let area = crate::test_temp_dir();
        let sleep = |name: &str| {
            let program = area.join(name);
            std::fs::copy("/bin/sleep", &program).unwrap();
            program
        };
        let plain = unique("_linux64");
        // Wrappers start the game's own Windows program under its file name.
        let odd = unique(") (w.exe");
        let long = unique("_a_name_past_fifteen");
        let replaced = unique("_exec");
        let mut children: Vec<_> = [&plain, &odd, &long]
            .map(|name| Command::new(sleep(name)).arg("60").spawn().unwrap())
            .into();
        // One number, two programs: the shell waits, then becomes the other.
        let mut shell = Command::new("/bin/sh")
            .args(["-c", "read line; exec \"$0\" 60"])
            .arg(sleep(&replaced))
            .stdin(Stdio::piped())
            .spawn()
            .unwrap();
        // Only a thread names the game: neither the command line, whose first
        // word is free to choose, nor the program's file does.
        let thread = unique("_linux64");
        children.push(
            Command::new(std::env::current_exe().unwrap())
                .arg0("another")
                .args(["--ignored", "--exact"])
                .arg("process_names::tests::waits_in_a_named_thread")
                .env("EXECS_TEST_THREAD", &thread)
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .unwrap(),
        );

        let count = |names: &[String], name: &str| names.iter().filter(|n| *n == name).count();
        let found_within = |name: &str, wanted: usize| {
            for _ in 0..200 {
                if both().iter().all(|names| count(names, name) == wanted) {
                    return true;
                }
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
            false
        };
        let results = [
            found_within(&plain, 1),
            found_within(&odd, 1),
            found_within(&long[..15], 1),
            found_within(&long, 0),
            found_within(&thread, 1),
            found_within(&replaced, 0),
        ];
        std::io::Write::write_all(&mut shell.stdin.take().unwrap(), b"\n").unwrap();
        let after_exec = found_within(&replaced, 1);
        children.push(shell);
        for mut child in children {
            let _ = child.kill();
            let _ = child.wait();
        }
        assert_eq!(results, [true; 6]);
        assert!(after_exec);
    }

    #[cfg(target_os = "linux")]
    #[test]
    #[ignore = "started by the test above"]
    fn waits_in_a_named_thread() {
        let Ok(name) = std::env::var("EXECS_TEST_THREAD") else {
            return;
        };
        std::thread::Builder::new()
            .name(name)
            .spawn(|| std::thread::sleep(std::time::Duration::from_secs(60)))
            .unwrap()
            .join()
            .unwrap();
    }

    /// On the programs that run right now, whatever they are.
    #[cfg(target_os = "linux")]
    #[test]
    fn a_look_misses_no_name_that_sysinfo_lists() {
        let counted = |names: Vec<String>| {
            let mut counts = std::collections::BTreeMap::new();
            for name in names {
                *counts.entry(name).or_insert(0) += 1;
            }
            counts
        };
        let mut missed = Vec::new();
        for _ in 0..50 {
            // Programs come and go, so what counts was there before and after.
            let before = counted(sysinfo_names());
            let own = counted(names());
            let after = counted(sysinfo_names());
            missed = before
                .into_iter()
                .filter_map(|(name, count)| Some((count.min(*after.get(&name)?), name)))
                .filter(|(count, name)| own.get(name).unwrap_or(&0) < count)
                .collect();
            if missed.is_empty() {
                return;
            }
        }
        panic!("{missed:?}");
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn a_made_up_process_list_is_read_like_its_stat_files() {
        let proc = crate::test_temp_dir();
        let add = |dir: &str, comm: Option<&[u8]>, stat: Option<&[u8]>| {
            let dir = proc.join(dir);
            std::fs::create_dir_all(&dir).unwrap();
            if let Some(comm) = comm {
                std::fs::write(dir.join("comm"), comm).unwrap();
            }
            if let Some(stat) = stat {
                std::fs::write(dir.join("stat"), stat).unwrap();
            }
        };
        // The main thread renamed itself; an older thread kept the name.
        add("10", Some(b"MainThrd\n"), Some(b"10 (MainThrd) S 1"));
        add("10/task/10", Some(b"MainThrd\n"), None);
        add("10/task/11", Some(b"tf_linux64\n"), None);
        add("13", Some(b"browser\n"), None);
        add("13/task/13", Some(b"browser\n"), None);
        add("13/task/14", Some(b"its thread\n"), None);
        add("20", Some(b"tf_win64.exe\n"), None);
        add("30", Some(b"a) (b c\n"), None);
        add("40", Some(b"ends in line\n\n"), None);
        // Only `comm` is refused, then everything, then the thread list.
        add("50", None, Some(b"50 (tf.exe) x) S 1 (y"));
        add("60", None, None);
        std::fs::create_dir(proc.join("60/comm")).unwrap();
        add("70", Some(b"no threads listed\n"), None);
        add("80", Some(b"\n"), None);
        add("90", Some(b"caf\xc3\xa9 \xff\n"), None);
        add("self", Some(b"not a number\n"), None);
        std::fs::write(proc.join("99"), b"not a folder").unwrap();
        // More processes than one worker takes.
        for number in 1000..1100 {
            add(
                &number.to_string(),
                Some(format!("p{number}\n").as_bytes()),
                None,
            );
        }
        let mut names = platform::names_below(&proc);
        names.sort();
        let mut expected: Vec<String> = (1000..1100).map(|number| format!("p{number}")).collect();
        expected.extend(
            [
                "MainThrd",
                "tf_linux64",
                "browser",
                "its thread",
                "tf_win64.exe",
                "a) (b c",
                "ends in line\n",
                "tf.exe) x",
                "no threads listed",
                "",
                "caf\u{e9} \u{fffd}",
            ]
            .map(String::from),
        );
        expected.sort();
        assert_eq!(names, expected);
        let _ = std::fs::remove_dir_all(proc);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn a_list_that_cannot_be_read_counts_as_running() {
        let proc = crate::test_temp_dir();
        for unreadable in [proc.join("missing"), proc.clone()] {
            let names = platform::names_below(&unreadable);
            assert_eq!(names, [UNREADABLE]);
            assert_eq!(answers(&names), [true; 3]);
            for game in [crate::GameId::Tf2, crate::GameId::Deadlock] {
                assert!(!crate::process_lock::game_seen_among(game, &names));
            }
        }
        let _ = std::fs::remove_dir_all(proc);
    }

    /// Every way a game or Steam shows up, by the names of its threads.
    #[cfg(target_os = "linux")]
    #[test]
    fn every_way_to_run_a_game_is_found() {
        const TF2: [bool; 3] = [true, false, false];
        const DEADLOCK: [bool; 3] = [false, true, false];
        let cases: [(&[&str], [bool; 3]); 10] = [
            // From Steam, and after TF2 renamed its main thread.
            (&["tf_linux64"], TF2),
            (&["MainThrd", "tf_linux64"], TF2),
            (&["MainThrd", "Worker", "tf_linux64"], TF2),
            // Through Proton.
            (&["tf_win64.exe", "wine_thread"], TF2),
            (&["MainThrd", "tf_win64.exe"], TF2),
            (&["MainThrd", "tf.exe"], TF2),
            (&["MainThrd", "deadlock.exe"], DEADLOCK),
            (&["MainThrd", "project8.exe"], DEADLOCK),
            (&["steam", "CHTTPClient"], [false, false, true]),
            // Something else, cut off at 15 letters by the kernel.
            (&["a_name_past_fif", "worker"], [false; 3]),
        ];
        for (threads, expected) in cases {
            let proc = crate::test_temp_dir();
            let main = proc.join("7");
            for (at, name) in threads.iter().enumerate() {
                let task = main.join("task").join((7 + at).to_string());
                std::fs::create_dir_all(&task).unwrap();
                std::fs::write(task.join("comm"), format!("{name}\n")).unwrap();
            }
            std::fs::write(main.join("comm"), format!("{}\n", threads[0])).unwrap();
            let names = platform::names_below(&proc);
            assert_eq!(names.len(), threads.len());
            assert_eq!(answers(&names), expected, "{threads:?}");
            let seen = crate::process_lock::game_seen_among(crate::GameId::Tf2, &names);
            assert_eq!(seen, expected[0]);
            let _ = std::fs::remove_dir_all(proc);
        }
    }

    #[cfg(windows)]
    #[test]
    fn a_look_finds_the_same_programs_as_sysinfo() {
        let own = std::env::current_exe().unwrap();
        let own = own.file_name().unwrap().to_string_lossy().into_owned();
        assert!(names().contains(&own));
        assert!(sysinfo_names().contains(&own));
    }
}
