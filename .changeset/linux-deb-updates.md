---
"@openfilm/desktop": patch
"openfilm": patch
---

Linux: notify `.deb` installs when a new release is available with a Download action instead of invoking `DebUpdater`, and strip leaked `resources/package-type` from `.AppImage` builds so AppImages always use `AppImageUpdater`.
