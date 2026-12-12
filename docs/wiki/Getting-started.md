[Contents](Home.md) · [Deutsch](Erste-Schritte.md)

# From signing in to finding your first letter

You can try PostFuchs with a browser, a running server and a piece of paper. Write “Willow Street, send meter reading on Monday” clearly on the paper. You can try this without a scanner or an AI key.

## Open PostFuchs

For a first installation, you need a Linux machine on your home network, Git and Docker with Docker Compose. Start with the [installation steps in English](https://github.com/FrankMudhenn/postfuchs/blob/main/README.md#try-it-out). The four folders under `postfuchs-daten/` are `scan`, `scan-privat`, `archiv` and `db`. The [detailed server guide in German](https://github.com/FrankMudhenn/postfuchs/blob/main/docs/betrieb.md#einrichten-mit-docker) shows how to give them to the account with ID 1000 and start PostFuchs.

Run `docker compose ps` from the `postfuchs` folder on your server. Look for **healthy** next to the `postfuchs` service.

- On the server itself, the default address is `http://localhost:3000`.
- On a phone or another computer, open the server’s HTTPS address. On those devices `localhost` would point to the device itself. Resolve any certificate warning before continuing. Keep PostFuchs off the public internet. See the [HTTPS setup guide in German](https://github.com/FrankMudhenn/postfuchs/blob/main/docs/betrieb-hinter-proxy.md).

## Create the first account

Do this before sharing the address. If you see **Sign in to PostFuchs**, use your existing account. If that screen comes as a surprise on a fresh installation, check [who set up the first account](https://github.com/FrankMudhenn/postfuchs/blob/main/docs/betrieb.md#5-das-erste-konto-anlegen) before uploading anything. The setup guide is in German.

1. On the server, run `docker compose logs postfuchs` in the `postfuchs` folder. Find the last **PostFuchs-Einrichtungscode** in the log. Each restart before you create an account generates a new code. If you set a code yourself, use that one. Keep the code and the log private.
2. Under **Create the first account**, choose a **Username** of 3 to 32 characters (A–Z, a–z, numbers, full stops, underscores or hyphens) and a **Password** of at least 10 characters. Repeat the password. The **Display name** is optional.
3. Enter the **Setup code** and select **Create account**. You are now signed in. Next time, enter your username and password and select **Sign in**.

To change the language for your account, go to **Settings** → **Appearance** → **Language**.

## Try it from start to finish

1. Go to **Archive** → **Upload photos** and take a photo of your note. Select **Private** in the dialogue and upload the photo as a letter. Your server recognises the text locally and keeps the letter away from AI.
2. Open the letter in **Archive**. Look for the **Private** label. Once text recognition finishes, switch to **Text** and check whether PostFuchs picked up “Willow Street”.
3. On the letter, go to **Tasks** → **Create task**. Enter “Send meter reading”, set the date to next Monday and select **Create task**.
4. Open **To do** to find the task. Select **Done** when you finish the exercise.

![The To do list on a phone shows two outstanding payments followed by an appointment with a Done button.](https://raw.githubusercontent.com/FrankMudhenn/postfuchs/main/site/en/bilder/fotos/handy.webp)

Use sample letters while testing a development build. Wait for a release intended for everyday use before trusting it with important documents. Before adding real letters, [set up a backup](Backup.md) and decide [which letters AI can read](AI-and-costs.md).

---

[Contents](Home.md) · [Upload PDFs, photos and scans](Letters-and-scanners.md)
