[Contents](Home.md) · [Deutsch](HTTPS-im-Heimnetz.md)

# Use HTTPS on your home network

When signing in from a phone or another computer, set up HTTPS before entering a password, the setup code or an AI key. A reverse proxy encrypts the connection from the browser to the server. Keep all ports closed to the internet on your router.

## Run Caddy on the same server

This example uses [PostFuchs in Docker](Installing-with-Docker.md) and Caddy installed directly on the same Debian or Ubuntu machine. Choose a name for your server on your home network. Replace `postfuchs.example` with that name and `192.0.2.20` with the server’s fixed address.

1. Run `docker version` and check the version under **Server**. Use [Docker 28 or later](https://docs.docker.com/engine/network/port-publishing/). Earlier versions can allow other devices on the same network to reach a port bound to `127.0.0.1`.
2. Set up a local DNS entry pointing the name to the server’s address. [Install Caddy](https://caddyserver.com/docs/install#debian-ubuntu-raspbian). Caddy needs ports 80 and 443 available on the server.
3. In the `postfuchs` folder, set `POSTFUCHS_WEB_PUBLISH=127.0.0.1:3000` in `.env` and run `docker compose up -d`. **Check from another device** that `http://192.0.2.20:3000` is now unreachable. If the port is still accessible, resolve that before continuing.

Add this block to `/etc/caddy/Caddyfile`. Keep existing entries for other services. If you use a different port, change it in both step 3 and the block.

```caddyfile
postfuchs.example {
    tls internal
    reverse_proxy 127.0.0.1:3000
}
```

Run `sudo systemctl reload caddy`. Transfer [Caddy’s public root certificate](https://caddyserver.com/docs/running#local-https-with-systemd) from `/var/lib/caddy/.local/share/caddy/pki/authorities/local/root.crt` to your devices over a trusted connection. Set them to trust it, including in the browser if necessary. Keep the private key file on the server.

## Tell PostFuchs which proxy to trust

1. Leave `POSTFUCHS_TRUSTED_PROXIES` empty for now. Open `https://postfuchs.example` on the second device. Resolve any certificate warnings before continuing. Wait to sign in.
2. In the project folder, run `docker compose logs postfuchs | grep X-Forwarded`. Find the warning for your request. The `"sender"` field shows the address PostFuchs sees. This can be a Docker address. Use it only after confirming that direct access is blocked as in step 3. Never trust the entire home network.
3. In `.env`, set `POSTFUCHS_TRUSTED_PROXIES=<address>` to that single address. Run `docker compose up -d` to apply the change. Restarting alone will not load changed settings.
4. Reopen the HTTPS address. After signing in, go to **Settings** → **System status**. Check that **Proxy** no longer shows **Details ignored**.

If PostFuchs still asks for HTTPS at the HTTPS address, the proxy address may have changed when Docker recreated the network. Keep the direct port restricted. Temporarily remove `POSTFUCHS_TRUSTED_PROXIES` and any explicit `POSTFUCHS_HTTPS_ONLY=an` from `.env`. Run `docker compose up -d` and repeat the steps above before signing in again.

---

[Contents](Home.md) · [Getting started](Getting-started.md)
