[Contents](Home.md) · [Deutsch](Sicherung.md)

# Back up and restore your letters

Accidentally deleted one letter? Try [Bin → Restore](Archive.md) first. A full restore takes the whole household back to an earlier point in time.

## Make your first backup to a NAS

A NAS is a separate storage device on your home network. PostFuchs backs up the archive and a copy of the database. Daily backups are off initially. **The files on the NAS are unencrypted, including private letters.** Restrict access to the backup folder.

1. Create a dedicated Windows network share on your NAS with SMB 3 and encryption. The NAS account for PostFuchs needs permission to read, write and delete files there. Keep the NAS address, share name and sign-in details somewhere safe away from the server.
2. Go to **Settings** → **Storage and backup**. Under **Destination**, choose **Windows network share on the NAS (SMB)**. Enter the NAS address, network share name, existing subfolder if any, username and password.
3. Select **Save backup destination**, then **Check connection** under **Overview**. A successful test means PostFuchs could write and delete a small file there.
4. Turn on **Daily backup** and choose the **Time**. Select **Back up now** for the first copy. Wait for the current time to appear under **Last successful backup**. Look for any reports of skipped files or damaged copies.

Under **Retention and warnings**, choose how long to keep old snapshots and when to warn you about missed backups. Select **Save** there. [Other backup options](https://github.com/FrankMudhenn/postfuchs/blob/main/docs/sicherung.md#fünf-wege-zum-nas) include SFTP, WebDAV, FTP and a network share mounted on the server. The detailed guide is in German.

## Practise restoring into empty folders

Occasionally test a restore on a second machine. Keep the test machine from writing to the same backup destination. Save your server configuration separately.

1. On the new server, follow the [first three setup steps in German](https://github.com/FrankMudhenn/postfuchs/blob/main/docs/betrieb.md#einrichten-mit-docker). Use the same or a newer version of PostFuchs. When building from source, run `docker compose build`. **Do not start PostFuchs yet.** The archive and database folders must be empty for the test.
2. List snapshots from the `postfuchs` folder. In this SMB example, substitute the NAS address, share and username. Add the subfolder to the path if you use one. Enter the password only when prompted.

   ```sh
   docker compose run --rm -it postfuchs node apps/server/dist/restore.js --smb //192.0.2.30/Sicherung --benutzer postfuchs --liste
   ```

3. Choose a snapshot by its start time in UTC. For the empty folders, repeat the command, replacing `--liste` with `--stand` followed by the full name from the list. Omitting both options would restore the latest snapshot.

## Restore on your existing server

First stop PostFuchs with `docker compose stop` and preserve the current data separately. **Restoring over existing data loses changes since the snapshot**, including payments you marked as paid. Letters you deleted since the backup may reappear. Read [what happens to newer letters and the full restore instructions](https://github.com/FrankMudhenn/postfuchs/blob/main/docs/sicherung.md#wiederherstellen) before overwriting anything. The German guide includes commands for other backup methods. Use the folder method for an SFTP backup.

## After a successful restore

Start the version built from source with `docker compose up -d`. Sign in with an account from the backup. Open a familiar letter and compare payments with your records.

**Was this a practice run?** Stop the test copy now with `docker compose stop`. Keep it disconnected from your AI provider, calendar, scanner and scheduled backups.

**Only on the server you will keep using**

- Check [AI approvals](AI-and-costs.md) before entering the API key again. Re-enter your calendar password if needed.
- Import the new public server key on your scanner.
- Daily backups are now off. Check the destination, re-enter the NAS password, test the connection and turn daily backups back on.

---

[Contents](Home.md) · [Update PostFuchs](Updating.md)
