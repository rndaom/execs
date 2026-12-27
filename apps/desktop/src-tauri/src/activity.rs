//! The app's entry point to the activity log in `logs/activity.log`.
//!
//! Unit tests in this crate build errors and fail fake downloads on purpose;
//! they must never append those lines to the developer's real execs data
//! folder, so under `cfg(test)` they only stay in memory. Core tests exercise
//! the log itself against temporary folders.

#[cfg(not(test))]
pub fn record(kind: &str, message: &str) {
    execs_core::activity_log::record(kind, message);
}

#[cfg(test)]
thread_local! {
    static RECORDED: std::cell::RefCell<Vec<String>> = const { std::cell::RefCell::new(Vec::new()) };
}

#[cfg(test)]
pub fn record(kind: &str, message: &str) {
    RECORDED.with_borrow_mut(|lines| lines.push(format!("{kind}: {message}")));
}

/// What this thread recorded since the last call.
#[cfg(test)]
pub fn take_recorded() -> Vec<String> {
    RECORDED.take()
}
