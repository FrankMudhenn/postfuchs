[Contents](Home.md) · [Deutsch](Private-Briefe.md)

# Keep letters away from AI

**Private** permanently excludes a letter from AI analysis. Your server can still recognise and search the text. **Everyone with an account in your household can read the letter**, even if you file it as private. For separate mail, use [separate installations](Household.md).

## Choose before sending

| Where is the letter? | How to keep it private |
| --- | --- |
| PDF | In **Archive**, choose **File as** → **Private** before selecting **Upload PDF**. |
| Phone photo | Check **Private** in the photo dialogue before submitting. |
| Scanner | Use a [scanner profile](Letters-and-scanners.md) with the SFTP destination folder `privat`. |
| Scan folder on the server | Put the file in the configured private inbox, normally `postfuchs-daten/scan-privat`. |

Open the letter and look for the **Private** label. Under **Details**, fill in the sender and date. Add a **Tag** and create a [task](Tasks.md) or [payment](Payments.md) if needed.

A folder called “Private” on the **Shelf** offers no protection. **Old letters** can still go to AI. For a file too large or protected for analysis, PostFuchs may offer **File without analysis**. This skips analysis without making the letter private.

## Chose Normal by mistake?

Open that exact letter. Under **Status**, select **Make private**, then **Mark as private**. This is permanent. Check whether PostFuchs says it already sent the letter. **You cannot recall anything the provider already received.** With the default waiting time of zero minutes, sending can start as soon as text recognition finishes.

Placing an unchanged copy of the original file in the private inbox also makes the existing letter private. Scanning the paper again can create a different file. Check both letters in that case, as the first may still be marked normal.

## Where else can information appear?

- The [backup on your NAS](Backup.md) includes private letters. The files on the NAS are unencrypted.
- Automatic calendar transfers exclude tasks from private letters by default. Under **Settings** → **Calendar** you can select **Also add tasks from private letters**. The calendar service then receives the type, title and due date. Take care with the title when exporting a single calendar entry too.

---

[Contents](Home.md) · [Set up AI, approve letters and check costs](AI-and-costs.md)
