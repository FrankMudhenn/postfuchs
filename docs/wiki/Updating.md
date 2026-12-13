[Contents](Home.md) · [Deutsch](Aktualisieren.md)

# Update PostFuchs

Find your installed version under **Settings** → **About PostFuchs**. Compare it with the [GitHub releases](https://github.com/FrankMudhenn/postfuchs/releases) and read the [change log](https://github.com/FrankMudhenn/postfuchs/blob/main/CHANGELOG.md#english). The `main` branch is for development.

The steps below cover both ways to [install with Docker](Installing-with-Docker.md). Keep your existing data folders and settings.

## Prepare to go back if needed

1. Wait for uploads to finish. Ask everyone in the household to save their work and pause new scans until the update is complete.
2. Make a [fresh backup](Backup.md). Without a NAS, follow the manual steps below. Resolve any errors, skipped files or damaged copies first. Note the backup time.
3. In the `postfuchs` folder on your server, run `git log -1 --oneline` and note the current revision. Keep a separate copy of your settings and note the Compose files in use. If you use a prebuilt image, record its full reference including the digest.

### Make a manual copy without a NAS

Stop PostFuchs with `docker compose stop`. Copy the entire `postfuchs-daten` folder to a new location outside the project, preserving ownership and permissions. Include any data folders stored elsewhere. Verify the copy before continuing. It contains letters and secrets. A copy on the same drive cannot protect against drive failure.

## Install a release

Run these commands one at a time in the `postfuchs` folder. Replace `VERSION` with the complete release tag, including the leading `v`.

```sh
git fetch --tags
git checkout VERSION
```

Stop if a command fails. If Git reports local changes, save those changes separately before switching versions.

- **Building from source?** Run `docker compose up -d --build`.
- **Using a prebuilt image?** Follow the image verification steps in [Install PostFuchs with Docker](Installing-with-Docker.md) for the chosen version. Update only `POSTFUCHS_IMAGE` if you already use `compose.image.yml`. When switching from a local build, add `compose.image.yml` directly after `docker-compose.yml` in `COMPOSE_FILE`. If `COMPOSE_FILE` is missing, start with `docker-compose.yml:compose.image.yml`. Keep all additional files in order, including any override that Compose previously loaded automatically. Run `docker compose pull postfuchs`, then `docker compose up -d --no-build --pull never`.

## Check that everything works

- After startup, `docker compose ps` shows **healthy** for the `postfuchs` service. This can take a few minutes.
- If the browser prompts you to **Reload**, save any edits first. Check the version and sign-in, open a familiar letter and verify that **Scanner** and **Storage and backup** are still configured under **Settings**.
- If PostFuchs fails to start, check the server log with `docker compose logs postfuchs`. Keep full logs private. To go back, stop the service, preserve the current data, switch to the previous revision and restore your old Compose settings and image reference. If the older version cannot open the upgraded database, you need the [backup](Backup.md) or manual copy from **before** the update. A restore loses changes since that snapshot.

---

[Contents](Home.md) · [Troubleshoot common problems](Troubleshooting.md)
