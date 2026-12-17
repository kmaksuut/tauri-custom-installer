//! Native window styling helpers (frameless window border + executable icon propagation).

use tauri::{Manager, Runtime};

/// Resource ID used by `tauri-build` (`tauri-winres`) for the main icon group,
/// also the ID the CLI preserves when it swaps in the publisher's icon.
#[cfg(target_os = "windows")]
const MAIN_ICON_RESOURCE_ID: usize = 32512;

/// Applies per-window native styling after the main window is created.
///
/// * `show_frame == false` (default): removes the 1px DWM border and top
///   white line (`set_shadow(false)`), disables Windows 11 DWM rounded corner
///   rims (`DWMWCP_DONOTROUND`) and glass/Mica system backdrops (`DWMSBT_NONE`)
///   so only the user's custom HTML/CSS frontend renders cleanly.
/// * `show_frame == true`: restores the system default shadow, border color,
///   and corner preference.
/// * Propagates the icon embedded in the running executable to the window
///   (title bar / taskbar / Alt-Tab) so setup and uninstall windows show the logo.
pub fn apply_window_style<R: Runtime>(app: &tauri::AppHandle<R>, show_frame: bool) {
    #[cfg(target_os = "windows")]
    {
        use windows_sys::Win32::Graphics::Dwm::DwmSetWindowAttribute;
        use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            LoadImageW, SendMessageW, ICON_BIG, ICON_SMALL, IMAGE_ICON, WM_SETICON,
        };

        const DWMWA_WINDOW_CORNER_PREFERENCE: u32 = 33;
        const DWMWCP_DEFAULT: u32 = 0;
        const DWMWCP_DONOTROUND: u32 = 1;
        const DWMWA_BORDER_COLOR: u32 = 34;
        const DWMWA_COLOR_DEFAULT: u32 = 0xFFFF_FFFF;
        const DWMWA_COLOR_NONE: u32 = 0xFFFF_FFFE;
        const DWMWA_SYSTEMBACKDROP_TYPE: u32 = 38;
        const DWMSBT_NONE: u32 = 1;

        let Some(window) = app.get_webview_window("main") else {
            return;
        };

        // Disable native DWM shadow on frameless windows so Tauri v2 does not
        // extend a 1px non-client top frame (`cyTopHeight = 1` white line).
        let _ = window.set_shadow(show_frame);

        let Ok(hwnd) = window.hwnd() else {
            return;
        };
        let hwnd_raw = hwnd.0 as isize as *mut core::ffi::c_void;

        let color: u32 = if show_frame {
            DWMWA_COLOR_DEFAULT
        } else {
            DWMWA_COLOR_NONE
        };
        let corner_pref: u32 = if show_frame {
            DWMWCP_DEFAULT
        } else {
            DWMWCP_DONOTROUND
        };
        let backdrop_none: u32 = DWMSBT_NONE;

        // Best effort: unsupported attributes on older Windows builds are ignored silently.
        unsafe {
            let _ = DwmSetWindowAttribute(
                hwnd_raw,
                DWMWA_BORDER_COLOR,
                &color as *const u32 as *const core::ffi::c_void,
                std::mem::size_of::<u32>() as u32,
            );
            let _ = DwmSetWindowAttribute(
                hwnd_raw,
                DWMWA_WINDOW_CORNER_PREFERENCE,
                &corner_pref as *const u32 as *const core::ffi::c_void,
                std::mem::size_of::<u32>() as u32,
            );
            if !show_frame {
                let _ = DwmSetWindowAttribute(
                    hwnd_raw,
                    DWMWA_SYSTEMBACKDROP_TYPE,
                    &backdrop_none as *const u32 as *const core::ffi::c_void,
                    std::mem::size_of::<u32>() as u32,
                );
            }

            let hinst = GetModuleHandleW(std::ptr::null());
            for (kind, size) in [(ICON_BIG, 32), (ICON_SMALL, 16)] {
                let icon = LoadImageW(
                    hinst,
                    MAIN_ICON_RESOURCE_ID as *const u16,
                    IMAGE_ICON,
                    size,
                    size,
                    0,
                );
                if !icon.is_null() {
                    SendMessageW(hwnd_raw, WM_SETICON, kind as usize, icon as isize);
                }
            }
        }

        // Bring the frameless installer window above the launching terminal/IDE on startup
        // (brief topmost pulse defeats Windows focus-stealing lock without staying pinned).
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.center();
        let _ = window.set_always_on_top(true);
        let _ = window.set_always_on_top(false);
        let _ = window.set_focus();
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (app, show_frame);
    }
}
