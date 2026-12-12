[Contents](Home.md) · [Deutsch](Aktualisieren.md)

# Update PostFuchs

Find your installed version under **Settings** → **About PostFuchs**. Compare it with the [GitHub releases](https://github.com/FrankMudhenn/postfuchs/releases) and read the [change log](https://github.com/FrankMudhenn/postfuchs/blob/main/CHANGELOG.md). The `main` branch is for development.

These steps cover Docker Compose when you build PostFuchs from source. For a prebuilt image pinned by its digest, follow the [image update guide in German](https://github.com/FrankMudhenn/postfuchs/blob/main/docs/versionen.md#update-und-rückkehr).

## Prepare to go back if needed

1. Wait for uploads to finish. Ask everyone in the household to save their work and pause new scans until the update is complete.
2. Make a [fresh backup](Backup.md). Without a NAS, use the [manual copy instructions in German](https://github.com/FrankMudhenn/postfuchs/blob/main/docs/betrieb.md#kopie-von-hand-ohne-nas). Resolve any errors, skipped files or damaged copies first. Note the backup time.
3. In the `postfuchs` folder on your server, run `git log -1 --oneline` and note the current revision. Keep a separate copy of any custom server configuration.

## Install a release

Run these commands one at a time in the `postfuchs` folder. Replace `VERSION` with the complete release tag, including the leading `v`. If there are no releases yet, use the [development build instructions in German](https://github.com/FrankMudhenn/postfuchs/blob/main/docs/betrieb.md#auf-eine-neue-fassung-aktualisieren) for testing.

```sh
git fetch --tags
git checkout VERSION
docker compose up -d --build
docker compose ps
```

Stop if a command fails. If Git reports local changes, save those changes separately before switching versions. The [server guide in German](https://github.com/FrankMudhenn/postfuchs/blob/main/docs/betrieb.md#auf-eine-neue-fassung-aktualisieren) covers custom settings.

## Check that everything works

- After startup, `docker compose ps` shows **healthy** for the `postfuchs` service. This can take a few minutes.
- If the browser prompts you to **Reload**, save any edits first. Check the version and sign-in, open a familiar letter and verify that **Scanner** and **Storage and backup** are still configured under **Settings**.
- If PostFuchs fails to start, check the server log with `docker compose logs postfuchs`. Keep full logs private. After a database upgrade, [returning to an older version](https://github.com/FrankMudhenn/postfuchs/blob/main/docs/betrieb.md#zurück-zu-einer-älteren-fassung) may require the backup from **before** the update. A restore loses changes since that snapshot. The rollback instructions are in German.

---

[Contents](Home.md) · [Troubleshoot common problems](Troubleshooting.md)
