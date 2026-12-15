# dataz Web

dataz is an open-source database IDE for writing queries, exploring schemas, and working with data in a browser. The container uses the same Rust backend as dataz Desktop.

[Source and setup](https://github.com/Mfuon2/dataz) · [Web configuration](https://github.com/Mfuon2/dataz/blob/main/docs/content/docs/web-api.mdx) · [Report an issue](https://github.com/Mfuon2/dataz/issues)

## Run the container

From the dataz checkout, set `DATAZ_RELEASE_IMAGE` to the published image reference with its digest, then start it with Compose.

```sh
docker compose -f deploy/docker-compose.release.yml up -d
```

To build from source, run `docker compose -f deploy/docker-compose.yml up -d --build`. Open <http://localhost:4224> and configure a login password before exposing the service.

Mount persistent storage at `/app/data`. Back up that volume as a unit because it contains both `dataz.db` and the managed encryption key. For server settings, HTTP MCP, and deployments behind a reverse proxy, see the [Web configuration guide](https://github.com/Mfuon2/dataz/blob/main/docs/content/docs/web-api.mdx).
