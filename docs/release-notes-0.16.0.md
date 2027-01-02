# Chartaurus 0.16.0

Chartaurus can now run on a server of your own, and you watch and steer it in the browser, on the phone too, after signing in with an access key.

## Downloads

| Platform | File |
|---|---|
| Windows | `Chartaurus_0.16.0_x64-setup.exe` |
| macOS (Apple silicon and Intel) | `Chartaurus_0.16.0_universal.dmg` |
| Linux | `.AppImage`, `.deb` or `.rpm` |
| Command line and server | `chartaurus-cli-v0.16.0-<platform>` (`.zip` on Windows, `.tar.gz` elsewhere) |

The builds are not code-signed yet. Windows SmartScreen asks once: More info, then Run anyway. On macOS, right-click the app and choose Open the first time; for the command line, `xattr -d com.apple.quarantine chartaurus pythia-server`.

Install it over the old version; settings, books and keys stay.

## New

- **The server shows Chartaurus in the browser.** The command line package now has a folder `web` with the pages. Start `pythia-server` and open its address: prices, positions, autopilots, limits and the stop button are there, on a phone too.
- **Sign in with an access key.** `chartaurus key` makes one. Once it is in the `.env` of the server, nobody gets in without it, neither in the browser nor in the terminal. A browser stays signed in for 30 days, and a new key signs every device out.
- **The terminal signs in too.** `chartaurus` reads the key from the environment or from `.env`.
- **"Own server" under Settings.** The desktop app keeps the address of your server and opens it in the browser.
- [docs/SERVER.md](https://github.com/SenseiIssei/Chartaurus/blob/main/docs/SERVER.md) shows how to set it up and how to reach it from elsewhere with a VPN, an SSH tunnel or https.

## Good to know

- **Without a key nothing changes.** Then whoever reaches the port can steer the server, so leave it on `127.0.0.1`.
- **Never open the port to the internet directly.** The server itself speaks http, and the key could be read on the way. Use one of the three ways in the guide.
- There is one key and no separate users. Whoever has it can do everything the server can, real orders included if you switched them on there.
- Exchange, broker and AI keys stay in the `.env` of the server. They cannot be typed in the browser.
- Drawings, lists, price alerts and the journal are kept in each browser. A backup moves them.
- A key needs at least 16 signs. With a shorter one the server does not start.

The full list is in `CHANGELOG.md`.

No strategy in Chartaurus is known to make money. Nothing in this release trades real money unless you switch it on. See SAFETY.md.
