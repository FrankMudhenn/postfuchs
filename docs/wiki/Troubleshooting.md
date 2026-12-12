[Contents](Home.md) · [Deutsch](Hilfe.md)

# When something goes wrong

On the page where the problem occurs, open **Help** → **Detailed help**. Under **Settings** → **System status**, check the server, database, full-text search, inbox and the time of the last letter received.

## I can’t get in

- **The page won’t load.** Check that you are on your home network and using the right HTTPS address. On the server, run `docker compose ps` in the `postfuchs` folder to check the service. See the [startup guide in German](https://github.com/FrankMudhenn/postfuchs/blob/main/docs/betrieb.md#4-starten).
- **The setup code fails.** After a restart without an account, only the latest generated code works. A code you set yourself takes precedence. [Create your first account](Getting-started.md).
- **Sign-in fails.** Use your username. After too many failed attempts, wait up to 15 minutes before trying again.

**Forgotten your password?** The person managing the server can replace `USERNAME` with the sign-in name and run this command in the `postfuchs` folder.

```sh
docker compose exec postfuchs node apps/server/dist/reset-password.js USERNAME
```

This signs the account out on every device and displays a new password. Keep the output private. Sign in with the new password and change it under [Settings → Accounts](Household.md).

## I can’t find a letter or its payment

| What do you see? | What to try |
| --- | --- |
| **Inbox problems** | Read the notice. For a scan, check the last file received and the destination folder under **Settings** → **Scanner**. |
| No new letter in **Archive** | Clear the search, reset filters and select **All letters** and **All years**. An identical file may already be in the archive or bin. |
| **On hold: too many pages** | PostFuchs found more than 50 pages. Check they belong to one letter before choosing **Process anyway**. |
| **Failed** | Open the letter, read the reason under **Status** and address it before choosing **Try again**. |
| Missing item in **To do** | Look under **Done** and **Deferred**. Add payments yourself for **Private** letters. Payments for **Old letters** start out as done. For other letters, check the [analysis status](AI-and-costs.md). |

## Analysis is waiting

**Key missing** means you need an API key to run analysis. Text recognition still works. For **Analysis paused**, read the notice under **Settings** → **AI provider**. Check the provider credit, spending limit, model or connection as indicated. If it is unclear whether the provider received the letter, choosing **Try again** could send the same letter again and incur another charge.

## A storage or backup warning appeared

PostFuchs warns you below 5 GB free and stops accepting new letters on the affected disk below 1 GB. Check **Storage and backup**. Free up space outside the PostFuchs data folders. Scans already accepted will wait. Resend rejected files.

For **The last backup is too old**, check whether the NAS is reachable. Select **Check connection**, then **Back up now** and verify the [last successful backup](Backup.md).

---

[Contents](Home.md) · [Create your first account and try a letter](Getting-started.md)
