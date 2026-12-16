# Install Dataz Web with Docker

Use Docker Desktop or Docker Engine. The browser connects to Dataz on port 4224. The container must be able to reach your database.

## Check the image

The public stable tag was unavailable when this guide was verified. Check [Docker Hub](https://hub.docker.com/r/mfuon2/dataz/tags) before continuing.

```sh
docker pull mfuon2/dataz:stable
```

If Docker reports a missing manifest or access denied, stop here. Use a [desktop release](https://github.com/Mfuon2/dataz/releases/latest) or ask your administrator for the deployed Dataz Web URL.

## Start the container

After the pull succeeds, run these commands in Bash. Enter a new password at the prompt.

```bash
read -rsp "Dataz password: " DATAZ_PASSWORD
echo
export DATAZ_PASSWORD
docker run -d --name dataz --restart unless-stopped \
  -p 127.0.0.1:4224:4224 \
  -v dataz-data:/app/data \
  -e DATAZ_PASSWORD="${DATAZ_PASSWORD:?A password is required}" \
  mfuon2/dataz:stable
unset DATAZ_PASSWORD
```

Open [Dataz Web](http://127.0.0.1:4224) on the Docker host and sign in. On Docker Desktop, use `host.docker.internal` for a database running on your computer. Inside the container, `localhost` refers to the container itself.

## Manage the installation

- Check startup with `docker logs --tail 50 dataz`.
- Stop and restart with `docker stop dataz` and `docker start dataz`.
- Keep the `dataz-data` volume. Back it up as a unit before replacing the container. It contains the profile database and its managed key.
