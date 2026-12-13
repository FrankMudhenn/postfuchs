[Contents](Home.md) · [Deutsch](Briefe-und-Scanner.md)

# Get letters into PostFuchs

In **Archive**, choose **File as** before you select a file. This sets the destination for the next upload. When you open the page again, it defaults to **Normal**.

| Upload option | Scanner folder | What happens? |
| --- | --- | --- |
| **Normal** | `post` | PostFuchs reads the text locally. Your [AI settings](AI-and-costs.md) determine when the letter goes to the provider. |
| **Private** | `privat` | You can search the text and fill in the details yourself. The letter never goes to AI. |
| **Old letters** | `altbestand` | If configured, use this for older paperwork. Analysis works as for **Normal**, but payments count as done. |

Keep the German folder names on the scanner even when you use PostFuchs in English. For confidential older paperwork, choose [Private](Private-letters.md) first, then tick **Old letters** on the letter.

## Upload a PDF or photos

- **Upload PDF** accepts several PDFs at once. Each becomes a separate letter. Save pages that belong together in a single PDF without a password, up to 50 MB. If any file is too large or invalid, select the other PDFs again.
- **Upload photos** turns all selected photos into **one** letter. Use **Add another page** to include the back. Rotate the images if needed, check the page order and destination, then upload the letter with the page count shown. Open the dialogue again for the next letter.

You can use up to 20 JPEG, PNG or WebP photos, up to 25 MB each and 100 MB in total. If your phone saves HEIC images, switch the camera to JPEG first.

Allow a few seconds after the upload finishes. Open the letter in **Archive** and check that all pages are legible. If it has more than 50 pages, PostFuchs waits for you to select **Process anyway** before it runs text recognition.

## Send scans straight to PostFuchs

1. Go to **Settings** → **Scanner** → **New scanner account**. Enter a username, select **Generate password**, store the password safely and select **Create scanner account**. You won’t see the password again after saving.
2. Under **Public server key**, download the appropriate key. Import it on the scanner. Use the RSA file if your device does not support Ed25519.
3. On the scanner, add an SFTP destination with password authentication. Use the server’s address on your home network, the scanner port (default `2222`), the scanner account and the imported key. If you use a tunnel or HTTPS proxy, the displayed host address may differ from the server’s address.
4. Choose a multi-page PDF without a password. For the first test, enter `privat` without a slash as the destination folder and scan a sample sheet. Use a separate profile for `post` to make the two destinations easy to tell apart on the device.

![Scanner accounts shows a new account with no connection attempts yet and a form for adding another account.](https://raw.githubusercontent.com/FrankMudhenn/postfuchs/main/site/en/bilder/fotos/scanner.webp)

Can you see your letter with the **Private** label in **Archive**? If it is missing, check **Last connection attempt** and **Last file received** on the scanner account. For more detail, see **Last connection**.

If your scanner saves to a folder, put PDFs directly in the watched scan folder. PostFuchs skips subfolders. Use a separate scanner account with a different user ID from PostFuchs (1000). A network drive must keep file IDs stable and restrict the `.postfuchs-uebergabe` subfolder to PostFuchs. If the drive cannot guarantee both, use a local folder or SFTP.

---

[Contents](Home.md) · [Find, file and recover letters](Archive.md)
