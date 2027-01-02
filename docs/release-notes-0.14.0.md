# Chartaurus 0.14.0

The four AI roles now work at the times you set, and Chartaurus tells you when there is a new version.

## Downloads

| Platform | File |
|---|---|
| Windows | `Chartaurus_0.14.0_x64-setup.exe` |
| macOS (Apple silicon and Intel) | `Chartaurus_0.14.0_universal.dmg` |
| Linux | `.AppImage`, `.deb` or `.rpm` |
| Command line | `chartaurus-cli-v0.14.0-<platform>` (`.zip` on Windows, `.tar.gz` elsewhere) |

The builds are not code-signed yet. Windows SmartScreen asks once: More info, then Run anyway. On macOS, right-click the app and choose Open the first time; for the command line, `xattr -d com.apple.quarantine chartaurus pythia-server`.

Install it over the old version; settings, books and keys stay.

## New

- **The AI roles at fixed times.** On the AI Signals page, open "Ask at fixed times". Chartaurus then asks your question by itself every day, Monday to Friday or once a week, and keeps the answer with the others. If you like, your computer tells you when it is there.
- **You see what it costs.** If Chartaurus knows the price of your model, you see about how much a plan costs in a month, and your spending limits for AI count here too. If it does not, it says so; then set a limit at your provider. The same plan cannot be added twice.
- **New versions.** The desktop app asks GitHub once a day whether there is a new version and shows a line with a link. You can switch that off under Settings, "New versions".
- The text of the newest 30 answers is kept, not only of ten.
- "About" shows the version you really run.

## Good to know

- **The roles only give an opinion.** They never send an order, not at fixed times either.
- Chartaurus has to be running, in the tray is enough, and the computer has to be awake. A time missed by less than six hours is made up for.
- After three failures in a row a plan switches itself off.
- Five plans at most. They stay on this computer and are not in a backup, so two computers do not pay twice.
- Planned questions were tested with a stand-in for an AI service, not yet with a real one. Start with one plan and look at what your provider charges.
- Chartaurus downloads and installs nothing by itself. Versions before this one do not show the note, so get this one by hand.

The full list is in `CHANGELOG.md`.

No strategy in Chartaurus is known to make money. Nothing in this release trades real money unless you switch it on. See SAFETY.md.
