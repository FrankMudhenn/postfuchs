[Contents](Home.md) · [Deutsch](Installation-mit-Docker.md)

# Install PostFuchs with Docker

For a **new installation**, you need a Linux machine on your home network, Git and Docker with the Compose plugin. Keep the ports closed on your router. Already running PostFuchs? Follow the [update guide](Updating.md) instead.

## Prepare the project and data folders

Choose a [GitHub release](https://github.com/FrankMudhenn/postfuchs/releases). This example uses `v1.0.0`. For another version, replace both the Git tag with its leading `v` and the image version without it. Run the commands one at a time on the server. Stop if a command fails.

```sh
git clone https://github.com/FrankMudhenn/postfuchs.git
cd postfuchs
git checkout v1.0.0
```

Stay in the `postfuchs` folder for the remaining commands. Create the settings file and four empty folders. The `postfuchs-daten` folder will hold your letters and database.

```sh
cp .env.example .env
mkdir -p postfuchs-daten/scan postfuchs-daten/scan-privat postfuchs-daten/archiv postfuchs-daten/db
sudo chown 1000:1000 postfuchs-daten/scan postfuchs-daten/scan-privat postfuchs-daten/archiv postfuchs-daten/db
ls -ln postfuchs-daten
```

Check that all four folders show `1000 1000`. Choose **one** of the two ways to start PostFuchs below. If you are [restoring a backup](Backup.md), keep PostFuchs stopped until the restore is complete.

## Prebuilt image

The image for 1.0.0 runs on Linux on x86-64 (`linux/amd64`). For other versions, check the platform in the release notes.

```sh
docker pull ghcr.io/frankmudhenn/postfuchs:1.0.0
docker image inspect ghcr.io/frankmudhenn/postfuchs:1.0.0 --format '{{range .RepoDigests}}{{println .}}{{end}}'
```

Compare the entire line for `ghcr.io/frankmudhenn/postfuchs` with the image reference in the release notes. Stop if the line is missing or differs. Add these two lines to `.env`. Replace the placeholder on the second line with the full verified reference, including `ghcr.io/frankmudhenn/postfuchs@sha256:` and all 64 characters of the digest.

```text
COMPOSE_FILE=docker-compose.yml:compose.image.yml
POSTFUCHS_IMAGE=<full verified reference>
```

```sh
docker compose pull postfuchs
docker compose up -d --no-build --pull never
```

## Build from source

Leave out the prebuilt image settings. Run `docker compose up -d --build`. The first build may take several minutes.

## Check the service

Run `docker compose ps`. Look for **healthy** next to `postfuchs` after about a minute. If a folder is missing or the service keeps restarting, check the four folders and their permissions. Keep the setup code and server logs private.

[Create your first account](Getting-started.md) straight away. On the server itself, open `http://localhost:3000`. To sign in from another device, [set up HTTPS](HTTPS-at-home.md) first.

## Installation with AI help

Give your assistant the [English installation summary](https://github.com/FrankMudhenn/postfuchs/blob/main/llms.en.txt) and this prompt.

> Help me install PostFuchs using the user guide at `https://github.com/FrankMudhenn/postfuchs/wiki/Installing-with-Docker`. First ask which operating system I use and whether Docker and Git are installed. Explain one step and what I should see, then wait for my reply. I will enter passwords, keys and the setup code myself. Never ask for them or for complete logs. Keep all ports closed to the internet. Do not delete or overwrite data.

---

[Contents](Home.md) · [Create your first account](Getting-started.md)
