# Chartaurus 0.17.0

The four AI roles can now look at a market every few hours by themselves, with fresh short candles.

## Downloads

| Platform | File |
|---|---|
| Windows | `Chartaurus_0.17.0_x64-setup.exe` |
| macOS (Apple silicon and Intel) | `Chartaurus_0.17.0_universal.dmg` |
| Linux | `.AppImage`, `.deb` or `.rpm` |
| Command line and server | `chartaurus-cli-v0.17.0-<platform>` (`.zip` on Windows, `.tar.gz` elsewhere) |

The builds are not code-signed yet. Windows SmartScreen asks once: More info, then Run anyway. On macOS, right-click the app and choose Open the first time; for the command line, `xattr -d com.apple.quarantine chartaurus pythia-server`.

Install it over the old version; settings, books and keys stay.

## New

- **Several times a day.** Under "Ask at fixed times" on the AI Signals page a plan can ask every 1, 2, 4, 8 or 12 hours, right after a candle has ended. It works for a single market and for a team.
- **Short candles go along.** The daily numbers hardly change within a few hours. So the roles also get the newest candles of 1 hour, or of 4 hours for plans from every 4 hours on.
- **Nothing is asked while a market is closed.** With shares that saves the questions of the night and the weekend.
- **The cost stands there first.** The page shows how many questions a day a plan makes, and what a month of them usually costs and can cost at most if Chartaurus knows the price of the model.
- **It goes on by itself** after a night without a network, or once your spending limit allows it again. After three real failures in a row it still switches itself off.

## Good to know

- **Every question costs as much as one you ask by hand**, and a team asks one for each market. Every hour is about 730 questions a month for one market. A model on your own computer costs nothing.
- Only for Claude models does Chartaurus know the price and keep your spending limits. For other providers set a limit there.
- The question stays the same: a higher price in 1, 7 or 30 days. There is no forecast for the next hours.
- Asking more often does not fill the score faster. An answer only counts once the one before is over.
- Markets from Alpha Vantage have whole days only and cannot be asked every few hours.
- The desktop app has to run, the tray is enough, and the computer has to be awake.
- The roles give an opinion and never send an order.

The full list is in `CHANGELOG.md`.

No strategy in Chartaurus is known to make money. Nothing in this release trades real money unless you switch it on. See SAFETY.md.
