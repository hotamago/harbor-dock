# Roadmap

Planned work, roughly in priority order. Open an issue before starting
something large.

## Next

- **Multi-monitor:** an option to show a dock on every monitor, or to
  follow the monitor that has the pointer.
- **Badges:** unread counts and progress through the Unity LauncherEntry
  D-Bus API, which many apps already emit.
- **Window previews:** a hover popup with live thumbnails of an app's
  windows, as an alternative to the menu.
- **Keyboard:** Super+1..9 activates the nth app, and arrow-key navigation
  once the dock is focused with Ctrl+Alt+Tab.

## Later

- **Background blur** behind the plate, using `Shell.BlurEffect`, with a
  setting and safe-mode fallback.
- **Folder and stack items:** a pinned folder that opens as a fan or grid,
  like macOS stacks.
- **Minimize into the app icon:** an animation that targets the icon's
  rectangle, by setting window icon geometry for the shell's minimize
  effect.
- **Top position** for setups that move the panel elsewhere.
- **Translations:** the strings already go through gettext (domain
  `harbor-dock`), but there are no `po/` files yet.
- **extensions.gnome.org release:** review the EGO guidelines and submit
  the `npm run pack` zip.

## Ideas, not committed

- A per-app setting to hide an app from the running section.
- A recently used files section next to Trash.
