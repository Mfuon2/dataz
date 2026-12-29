# Run Dataz Web with Docker

Dataz Web is the browser edition of [Dataz](https://github.com/Mfuon2/dataz), a database IDE for 89 database types. This guide runs it in a container on your own computer or server.

You need Docker Desktop or Docker Engine. The container must be able to reach the databases you want to open.

## Images

The same multi-platform image (Linux amd64 and arm64) is published to two registries:

| Registry | Image |
| --- | --- |
| GitHub Container Registry | `ghcr.io/mfuon2/dataz` |
| Docker Hub | `mfuon2/dataz` |

| Tag | Contents |
| --- | --- |
| `latest`, `stable` | The current stable release |
| `beta` | The current beta release |
| `v0.6.81` (any release version) | That exact release. It never changes |

Tags that start with `build-cache-` hold CI build caches. They aren't images, and `docker pull` rejects them with `mismatched image rootfs and manifest layers`.

## Quick start (terminal)

The container listens on port **4224** inside the container. You choose the port on your computer. This guide uses **4225**, because the Dataz desktop app already uses 4224 on your computer when it's running.

Run these commands in a terminal. At the prompt, type the password you'll use to sign in to Dataz Web. It isn't shown as you type.

```bash
read -rsp "Choose a Dataz password: " DATAZ_PASSWORD; echo
docker run -d --name dataz --restart unless-stopped \
  -p 127.0.0.1:4225:4224 \
  -v dataz-data:/app/data \
  -e DATAZ_PASSWORD="$DATAZ_PASSWORD" \
  ghcr.io/mfuon2/dataz:latest
unset DATAZ_PASSWORD
```

Open **http://localhost:4225** and sign in with that password.

What each part does:

- `-p 127.0.0.1:4225:4224` makes the container's port 4224 available at port 4225 on your computer. Only your computer can connect. Without `-p`, nothing outside the container can reach Dataz.
- `-v dataz-data:/app/data` keeps your connections, settings and saved SQL in a Docker volume named `dataz-data`. They survive restarts, upgrades and container removal.
- `-e DATAZ_PASSWORD` sets the sign-in password.
- `--restart unless-stopped` starts Dataz again after a reboot.

## Quick start (Docker Desktop)

1. Open **Images**. If `ghcr.io/mfuon2/dataz` isn't listed, search for `mfuon2/dataz` in the search bar and select **Pull**.
2. Select **Run** next to the image, then expand **Optional settings**. Don't skip this step.
3. Fill in the settings:
   - **Container name**: `dataz`
   - **Host port**: `4225`. This field is what makes Dataz reachable. If you leave it empty, the container runs but your browser can't connect.
   - **Volumes**: Host path `dataz-data`, Container path `/app/data`
   - **Environment variables**: Variable `DATAZ_PASSWORD`, Value your chosen password
4. Select **Run**, then open **http://localhost:4225**.

To check the port afterwards, open **Containers**. The **Port(s)** column must show `4225:4224`. If it shows only `4224` or is empty, delete the container and run it again with a host port.

## Which address to open

Open `http://localhost:<host port>`, for example `http://localhost:4225`. On another device, use the server's address instead of `localhost`. That only works if you published the port beyond `127.0.0.1` (see [Share with your network](#share-with-your-network)).

The log line `Dataz Web server starting on http://0.0.0.0:4224` describes the inside of the container. `0.0.0.0` means "listening on every network interface", and 4224 is the port inside the container. Neither one is the address to type in your browser.

## Passwords and first sign-in

- **With `DATAZ_PASSWORD`**, Dataz asks for that password. Setting the variable again replaces the password the next time the container is created.
- **Without `DATAZ_PASSWORD`**, the first person who opens Dataz Web creates the password in the browser. Do this immediately after starting the container, and never leave a container without a password reachable from a network.

A captcha appears after failed sign-ins. Set `DATAZ_WEB_CAPTCHA` to pin its behaviour for managed deployments.

## Connect to your databases

Dataz runs inside the container, so `localhost` in a connection means the container itself, not your computer.

| Where the database runs | Host to enter in Dataz |
| --- | --- |
| On your computer (Docker Desktop on macOS or Windows) | `host.docker.internal` |
| On your computer (Docker Engine on Linux) | Add `--add-host=host.docker.internal:host-gateway` to `docker run`, then use `host.docker.internal` |
| In another container | Put both containers on the same Docker network and use the other container's name |
| On another server | Its hostname or IP address, as you'd use it from the Docker host |

Use the database's own port, for example 5432 for PostgreSQL, not 4224 or 4225.

## Docker Compose

Save this as `compose.yaml`, then run `docker compose up -d`:

```yaml
services:
  dataz:
    image: ghcr.io/mfuon2/dataz:latest
    container_name: dataz
    restart: unless-stopped
    ports:
      - "127.0.0.1:4225:4224"
    volumes:
      - dataz-data:/app/data
    environment:
      DATAZ_PASSWORD: ${DATAZ_PASSWORD:?Set DATAZ_PASSWORD before starting}
    extra_hosts:
      - "host.docker.internal:host-gateway"

volumes:
  dataz-data:
```

Start it with a password from your shell, so the password is never saved in the file:

```bash
read -rsp "Choose a Dataz password: " DATAZ_PASSWORD; echo
export DATAZ_PASSWORD
docker compose up -d
unset DATAZ_PASSWORD
```

## Share with your network

To let other devices connect, publish the port on every interface by replacing `127.0.0.1:4225:4224` with `4225:4224`. Anyone who can reach port 4225 then sees the sign-in page. So:

- always set a strong `DATAZ_PASSWORD`
- prefer a reverse proxy with HTTPS (Caddy, nginx, Traefik or Cloudflare Tunnel) in front of Dataz
- behind HTTPS, set `DATAZ_WEB_COOKIE_SECURE=true` so the sign-in cookie is only sent over HTTPS
- to serve Dataz under a sub-path such as `https://example.com/dataz/`, set `DATAZ_PUBLIC_BASE_PATH=/dataz`

## Manage the container

| Task | Command |
| --- | --- |
| See startup messages and errors | `docker logs --tail 50 dataz` |
| Stop, then start again | `docker stop dataz` then `docker start dataz` |
| Upgrade to the newest image | `docker pull ghcr.io/mfuon2/dataz:latest`, then `docker rm -f dataz` and run the `docker run` command again |
| Back up your data | `docker run --rm -v dataz-data:/data -v "$PWD":/backup alpine tar czf /backup/dataz-data.tgz -C /data .` |

Upgrading never deletes the `dataz-data` volume. Back it up before upgrading: it holds the profile database and the key that encrypts saved passwords, and the two only work together.

To try a beta, use the `beta` tag with a separate volume (for example `dataz-beta-data`) and a different host port, so it can't change your stable data.

## Troubleshooting

| What you see | Cause and fix |
| --- | --- |
| Browser: "This site can't be reached" | No host port is published. Run `docker ps`: the PORTS column must show `127.0.0.1:4225->4224/tcp`. If it shows only `4224/tcp`, remove the container and start it again with `-p 127.0.0.1:4225:4224` or a Docker Desktop host port. |
| Browser: blank page or **HTTP ERROR 404** at `localhost:4224` | Something else answered on port 4224, usually the Dataz desktop app. Use the host port you published, such as 4225. To see what's using a port, run `lsof -nP -iTCP:4224 -sTCP:LISTEN` on macOS or Linux. |
| You typed `http://0.0.0.0:4224` | That address comes from the container log and describes the inside of the container. Open `http://localhost:<host port>` instead. |
| `docker run` fails with "port is already allocated" or "address already in use" | Choose another host port, for example `-p 127.0.0.1:4230:4224`, and open `http://localhost:4230`. |
| A connection to `localhost` fails inside Dataz | `localhost` is the container. Use `host.docker.internal` (see [Connect to your databases](#connect-to-your-databases)). |
| `mismatched image rootfs and manifest layers` while pulling | You pulled a `build-cache-*` tag. Pull `latest`, `stable`, `beta` or a version tag instead. |
| You forgot the password | Remove the container and start it again with a new `DATAZ_PASSWORD`, using the same volume. Your connections are kept. |

More documentation: [Dataz on GitHub](https://github.com/Mfuon2/dataz) · [Releases](https://github.com/Mfuon2/dataz/releases)
