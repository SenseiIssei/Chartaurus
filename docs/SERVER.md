# Chartaurus on a server of your own

Chartaurus can run on a computer that is always on, for example a small rented server or a PC at home. It keeps watching and trading when your own computer is off. You see and steer it in the browser, on the phone too, and sign in with an access key.

Without exchange or broker keys it trades with practice money only. Read [SAFETY.md](../SAFETY.md) before you use real money.

## Set it up

1. Take the `chartaurus-cli` file for your system from the [newest release](https://github.com/SenseiIssei/Chartaurus/releases/latest) and unpack it on the server. In it are `pythia-server`, `chartaurus` and the folder `web` with the pages.
2. Make an access key. This writes a new one into the settings:

   ```bash
   cp .env.example .env
   ./chartaurus key >> .env
   ```

   On Windows:

   ```powershell
   Copy-Item .env.example .env
   .\chartaurus.exe key | Add-Content .env
   ```

3. Start it in this folder, so that it finds `.env`:

   ```bash
   ./chartaurus serve
   ```

4. On the same computer open `http://127.0.0.1:8787` in a browser and sign in with the key from `.env`.

A key of your own needs at least 16 letters, numbers or signs. If it is shorter the server does not start. Without a key everything works as before: nobody is asked, so leave the server on `127.0.0.1` then.

## Reach it from elsewhere

The server itself speaks http only, and the key would travel in plain text. Choose one of these ways.

**Private network, the easiest way.** With a VPN such as WireGuard or Tailscale on the server and on your devices, set `PYTHIA_BIND` in `.env` to the address the server has in that network, for example `PYTHIA_BIND=100.101.102.103:8787`, and open `http://100.101.102.103:8787`. The VPN encrypts everything. The sign-in page still says that the connection is not encrypted, because it cannot see the VPN.

**SSH tunnel.** Nothing has to be changed on the server:

```bash
ssh -N -L 8787:127.0.0.1:8787 you@your-server
```

As long as it runs, `http://127.0.0.1:8787` on your computer is the server.

**Your own web address with https.** Put a web server in front that takes care of https, and leave Chartaurus on `127.0.0.1`. With Caddy this is the whole file:

```
trade.example.org {
    reverse_proxy 127.0.0.1:8787
}
```

and in `.env`:

```
PYTHIA_ALLOWED_ORIGINS=https://trade.example.org
```

With nginx pass on the name, the protocol and the live connection:

```nginx
location / {
    proxy_pass http://127.0.0.1:8787;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
}
```

Never open port 8787 to the internet directly.

On a phone, add the page to the home screen and it starts like an app. iPhones and Android phones want https for that.

## In the terminal

`chartaurus` reads the key from the environment or from the `.env` in its folder:

```bash
./chartaurus status
PYTHIA_ACCESS_KEY=... ./chartaurus --url https://trade.example.org status
```

Programs of your own send `Authorization: Bearer <key>` with every request.

## Good to know

- A browser stays signed in for 30 days. Under Settings, "Own server" you sign out. A new key in `.env` and a restart sign every device out.
- There is one key and no separate users. Whoever has it can do everything the server can, real orders included if you switched them on there.
- Exchange, broker and AI keys are set in `.env` on the server, not in the browser.
- Drawings, lists, price alerts and the journal stay in each browser. Settings, Backup moves them to another one.
- Wrong keys are answered slowly and one after the other.
- To start it by itself after a restart use systemd on Linux or the Task Scheduler on Windows, with the folder of `.env` as the working directory.

How it is protected in detail is in [SECURITY.md](../SECURITY.md).
