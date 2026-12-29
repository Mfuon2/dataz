# Kingbase golang driver - A pure Go postgres driver for Go's  package

## Install

	go get gitea.com/kingbase/gokb

## Implementation

* SSL
* Handles bad connections for `database/sql`
* Scan `time.Time` correctly (i.e. `timestamp[tz]`, `time[tz]`, `date`)
* Scan binary blobs correctly (i.e. `bytea`)
* Package for `hstore` support
* COPY FROM support
* pq.ParseURL for converting urls to connection strings for sql.Open.
* Many libpq compatible environment variables
* Unix socket support
* Notifications: `LISTEN`/`NOTIFY`
* pgpass support
* GSS (Kerberos) auth

## Testing

`go test` is used for testing.  See [TESTS.md](TESTS.md) for more details.

## Changes

Modified from github.com/lib/pq