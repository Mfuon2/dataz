/// nanosleep64 stub for WinLibs MinGW-w64 (POSIX UCRT).
///
/// WinLibs' pthread header declares `nanosleep64`, but `libpthread.a`
/// doesn't export the symbol, so C code in dependencies such as `aws-lc-sys` fails to link.
/// This module is only compiled for the `x86_64-pc-windows-gnu` target and provides a weak stub
/// to satisfy the linker. The function is only used for thread backoff timing, not on a critical path.
#[cfg(all(target_os = "windows", target_env = "gnu"))]
use std::time::Duration;

#[cfg(all(target_os = "windows", target_env = "gnu"))]
#[repr(C)]
struct Timespec64 {
    tv_sec: i64,  // __time64_t — always 64-bit on Windows
    tv_nsec: i32, // long — always 32-bit on Windows
}

/// nanosleep64 stub: uses std::thread::sleep instead.
/// Remove this module once WinLibs exports the symbol correctly.
#[cfg(all(target_os = "windows", target_env = "gnu"))]
#[no_mangle]
extern "C" fn nanosleep64(request: *const Timespec64, remain: *mut Timespec64) -> i32 {
    if request.is_null() {
        return -1;
    }
    unsafe {
        let ms = ((*request).tv_sec * 1000).saturating_add((*request).tv_nsec as i64 / 1_000_000);
        // Guard against extreme timeouts causing a panic (thread::sleep rejects overly long durations)
        let ms = ms.clamp(1, 60_000); // at least 1 ms, at most 60 s
        std::thread::sleep(Duration::from_millis(ms as u64));
    }
    if !remain.is_null() {
        unsafe {
            (*remain).tv_sec = 0;
            (*remain).tv_nsec = 0;
        }
    }
    0
}
