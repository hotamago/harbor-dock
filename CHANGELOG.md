# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added

- "Dock Settings…" in the right-click menu of the Applications button and
  of the empty dock plate.
- While dragging, drops a little beside or above the plate also count.

### Fixed

- Bottom docks no longer overlap overview window preview badges/captions or
  the bottom of the app grid.
- Drag to reorder or pin did nothing with hide mode "Never". The actor that
  reserves screen space covered the dock, and GNOME's drag and drop picked
  it as the drop target.

## [0.1.0] - 2026-12-08

### Added

- First release for GNOME Shell 50.
- macOS-style dock with monotonic fish-eye magnification and sharp,
  high-resolution icons.
- Bottom, left and right positions. Side docks stay clear of the top bar.
- Intellihide, autohide and always-visible modes. A hidden dock is
  revealed with a pressure barrier, or an edge zone when barriers are
  unavailable.
- Pinned and running apps, running indicators (none, one dot, or one dot
  per window), launch and attention bounce, and tooltips.
- Drag to reorder, pin from the app grid, and drag off the dock to unpin.
- Applications button and a Trash item with a live full or empty state and
  an "Empty Trash" action.
- The shell's own app menu on right click or long press. Scroll over an
  app to cycle its windows.
- Light and dark styles that follow the system, with adjustable opacity
  and corner radius.
- Fault tolerance: scoped resource ownership, error boundaries, automatic
  rebuild, circuit breaker with safe mode, and a watchdog that repairs
  blank icons.
- Preferences window built with libadwaita.
- Unit tests for the pure logic, and a headless GNOME Shell integration
  test.
