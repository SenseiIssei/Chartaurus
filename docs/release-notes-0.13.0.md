# Chartaurus 0.13.0

Three more exchanges for your coins: Bitget, KuCoin and Gate.

## Downloads

| Platform | File |
|---|---|
| Windows | `Chartaurus_0.13.0_x64-setup.exe` |
| macOS (Apple silicon and Intel) | `Chartaurus_0.13.0_universal.dmg` |
| Linux | `.AppImage`, `.deb` or `.rpm` |
| Command line | `chartaurus-cli-v0.13.0-<platform>` (`.zip` on Windows, `.tar.gz` elsewhere) |

The builds are not code-signed yet. Windows SmartScreen asks once: More info, then Run anyway. On macOS, right-click the app and choose Open the first time; for the command line, `xattr -d com.apple.quarantine chartaurus pythia-server`.

Install it over the old version; settings, books and keys stay.

## New

- **Bitget, KuCoin and Gate.** See your balance and your own fees, buy and sell coins with market and limit orders. With Kraken, Coinbase, Binance, Bybit, OKX, Bitvavo and Alpaca that makes ten accounts you can connect.
- **Accounts from Europe.** KuCoin and Gate have a site of their own for Europe. Pick it next to the key.
- **Stops** rest at the exchange at Bitget and Gate, and also work while Chartaurus is closed. At KuCoin Chartaurus watches them itself.
- **Practise at Bitget** with its demo account.

## Good to know

- **No real order was sent to these three yet.** They are checked against the exchanges' documents and against a stand-in. Start with a very small order and compare it with what the exchange shows.
- At KuCoin a stop only works while Chartaurus runs. At Gate a stop ends after 30 days at the latest, and Chartaurus puts a new one there if it runs.
- Bitget and Gate count a market buy in dollars. Chartaurus buys with a limit 1 % above the best offer instead, and what does not fill at once is dropped.
- Gate does not tell what a key may do. Look yourself that it cannot withdraw.
- Only coins you own can be sold. Selling short and futures with real money stay locked.
- Which countries an exchange serves is up to the exchange.

The full list is in `CHANGELOG.md`.

No strategy in Chartaurus is known to make money. Nothing in this release trades real money unless you switch it on. See SAFETY.md.
