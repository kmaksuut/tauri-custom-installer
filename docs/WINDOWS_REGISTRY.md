# Windows Registry & Integration Specification

`tauri-custom-installer` adheres to Microsoft's guidelines for desktop application registration under Windows 10 and Windows 11, with full parity with Tauri's NSIS bundler plus scope isolation, pre-mutation snapshots, and safe `TCI_DRY_RUN=1` sandboxing.

---

## 1. Add/Remove Programs (Installed Apps)

Depending on the selected `installScope` (`perUser` vs `perMachine`), every installation registers an uninstall subkey under:
- **Per-User (`perUser`, default, no UAC prompt)**:
  `HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Uninstall\<AppId>`
- **Per-Machine (`perMachine`, Administrator — fails fast with `ELEVATION_REQUIRED` when un-elevated)**:
  `HKEY_LOCAL_MACHINE\Software\Microsoft\Windows\CurrentVersion\Uninstall\<AppId>`
- **Sandbox Dry-Run (`TCI_DRY_RUN=1`, e.g. `bunx tci dev --tauri`)**:
  `HKEY_CURRENT_USER\Software\tci-sandbox\Uninstall\<AppId>`

### Values Written:

```reg
Windows Registry Editor Version 5.00

[HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Uninstall\com.example.myapp]
"DisplayName"="My Awesome App"
"DisplayVersion"="1.0.0"
"Publisher"="Example Corp"
"DisplayIcon"="C:\\Users\\<User>\\AppData\\Local\\My Awesome App\\my-app.exe,0"
"InstallLocation"="C:\\Users\\<User>\\AppData\\Local\\My Awesome App"
"InstallDate"="20261206"
"UninstallString"="\"C:\\Users\\<User>\\AppData\\Local\\My Awesome App\\uninstall.exe\" --uninstall"
"QuietUninstallString"="\"C:\\Users\\<User>\\AppData\\Local\\My Awesome App\\uninstall.exe\" --uninstall /S"
"EstimatedSize"=dword:00012c00
"VersionMajor"=dword:00000001
"VersionMinor"=dword:00000000
"NoModify"=dword:00000001
"NoRepair"=dword:00000000
"TciScope"="perUser"
"TciDesktopShortcut"=dword:00000001
"TciStartMenuShortcut"=dword:00000001
"TciAutostart"=dword:00000000
```

---

## 2. `App Paths`, File Associations, Deep Links & Ownership Snapshots

- **`App Paths`**:
  Registered under `Software\Microsoft\Windows\CurrentVersion\App Paths\<executableName>` (with `TciOwnerAppId = <AppId>`) so users can launch the application from `Win + R`.
- **File Associations (`bundle.fileAssociations`)**:
  Registered under `Software\Classes\.<ext>` and `Software\Classes\<AppId>.<ext>` (validating extensions and blocking executable/script types like `.exe`, `.bat`, `.ps1`), followed by `SHChangeNotify(SHCNE_ASSOCCHANGED)` to refresh Explorer icons immediately.
- **Custom URL Schemes (`urlSchemes`)**:
  Validated against strict RFC 3986 syntax (`^[A-Za-z][A-Za-z0-9+.-]{0,63}$`, blocking reserved schemes like `http`, `https`, `file`, `javascript`, and `ms-*`) and registered under `Software\Classes\<scheme>` with the `URL Protocol` marker, `TciOwnerAppId`, and `shell\open\command` pointing to `"<exe>" "%1"`. Installing per-machine (`HKLM`) cleans up stale same-`app_id` entries in `HKCU` to prevent silent shadowing.
- **Pre-Mutation Snapshots & Scope Isolation (`RegistrySnapshot`)**:
  Before overwriting any existing `.ext` default handler, URL scheme handler, `App Paths` entry, or `Run` entry, `packages/core/src/registry.rs` snapshots prior values (including `previousOwnerAppId` and target `hive`) into `.tci/manifest.json` and stamps `TciOwnerAppId`. On rollback or uninstallation, uninstall verifies both `TciOwnerAppId` and `shell\open\command` executable target ownership before restoring prior handlers or deleting keys, and cleanup stays strictly isolated to the installed hive (`HKCU` for `perUser`, `HKLM` for `perMachine`, or `HKCU\Software\tci-sandbox\...` under `TCI_DRY_RUN=1`).

---

## 3. Startup Registration (`Run` Key) & `PATH`

- **Start with Windows (`Run` Key)**:
  When enabled, the executable path is registered under `Software\Microsoft\Windows\CurrentVersion\Run` (scoped to `HKCU` or `HKLM`, or `HKCU\Software\tci-sandbox\Run` under `TCI_DRY_RUN=1`) and removed automatically on uninstallation if still owned by the installed path.
- **System/User `PATH` (`install.addToPath`)**:
  Appends `<install_dir>` to `HKCU\Environment` (`perUser`) or `HKLM\SYSTEM\CurrentControlSet\Control\Session Manager\Environment` (`perMachine`) and broadcasts `WM_SETTINGCHANGE("Environment")`. Under `TCI_DRY_RUN=1`, writes stay isolated inside `HKCU\Software\tci-sandbox\Environment`.

---

## 4. Shell Shortcuts (`.lnk`) & Toast Notification AUMID

Shortcuts are created using direct Win32 COM (`IShellLinkW` + `IPersistFile` + `IPropertyStore`) — zero PowerShell/VBScript shell-outs:
- **Desktop**: `%USERPROFILE%\Desktop\<AppName>.lnk` (or `%PUBLIC%\Desktop\<AppName>.lnk` for `perMachine`)
- **Start Menu Programs**: `%APPDATA%\Microsoft\Windows\Start Menu\Programs\<StartMenuFolder>\<AppName>.lnk` (or `%ProgramData%\Microsoft\Windows\Start Menu\Programs\...` for `perMachine`)
- **`System.AppUserModel.ID` (`PKEY_AppUserModel_ID`)**: Stamped with `<AppId>` so Windows 10/11 Toast Notifications (`tauri-plugin-notification`) and taskbar grouping work out of the box.
