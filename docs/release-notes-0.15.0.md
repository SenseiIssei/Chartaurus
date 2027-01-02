# Chartaurus 0.15.0

You can now keep several teams of AI roles, each with its own markets, provider and wishes, and its own score.

## Downloads

| Platform | File |
|---|---|
| Windows | `Chartaurus_0.15.0_x64-setup.exe` |
| macOS (Apple silicon and Intel) | `Chartaurus_0.15.0_universal.dmg` |
| Linux | `.AppImage`, `.deb` or `.rpm` |
| Command line | `chartaurus-cli-v0.15.0-<platform>` (`.zip` on Windows, `.tar.gz` elsewhere) |

The builds are not code-signed yet. Windows SmartScreen asks once: More info, then Run anyway. On macOS, right-click the app and choose Open the first time; for the command line, `xattr -d com.apple.quarantine chartaurus pythia-server`.

Install it over the old version; settings, books and keys stay.

## New

- **Teams of AI roles.** On the AI Signals page, press "Save as a team". A team has a name, up to five markets, a provider and model, a script if you like, its limits, and what each role should look at. You can keep six teams.
- **One press asks all its markets**, one after the other, and shows the answers in one list. If the prices of one market cannot be read, the others are still asked.
- **Teams work at fixed times too.** A plan asks what the team is set to when the time comes.
- **Each team has its own score**, so you can compare them. Answers from before count as they did, without a team.

## Good to know

- **Teams only give an opinion.** They never send an order.
- Every market is a question of its own with four calls, so five markets cost five times as much. If Chartaurus knows the price of your model, it shows the price for all of them before you ask. Your spending limits for AI count here too.
- With several teams one of them looks good by luck alone. That is no reason to trust it.
- If there is no key for the provider of a team, Chartaurus says so and asks nothing. It does not switch to another provider.
- Deleting a team deletes its plans. Its answers stay. Teams are in the backup, plans are not.
- Teams were tested with a stand-in for an AI service, not yet with a real one. Start with one or two markets and look at what your provider charges.
- On the command line there are no teams: a file with `--setup` holds the limits and wishes, for one market at a time.

The full list is in `CHANGELOG.md`.

No strategy in Chartaurus is known to make money. Nothing in this release trades real money unless you switch it on. See SAFETY.md.
