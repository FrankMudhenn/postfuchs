<p align="center">
  <img src="assets/branding/readme-banner.png" alt="PostFuchs: a fox wearing glasses sorts letters into a filing box" width="760">
</p>

[Deutsch](README.md) · **English**

# PostFuchs

PostFuchs reads your scanned letters, tags them and files them away. It shows you what you need to pay, who to pay and by when. You can see the letter right alongside those details.

[Install with Docker](https://github.com/FrankMudhenn/postfuchs/wiki/Installing-with-Docker) · [Get started with the user guide](https://github.com/FrankMudhenn/postfuchs/wiki/Getting-started) · [Troubleshooting](https://github.com/FrankMudhenn/postfuchs/wiki/Troubleshooting)

[▶ Watch the video tour (4:35)](https://postfuchs.fnord.red/en/#video) · [MP4 (46 MB)](site/videos/postfuchs-vorstellung-en.mp4)

[![Video tour of PostFuchs showing a sample bill alongside its payment details](site/videos/postfuchs-vorstellung-en.webp)](https://postfuchs.fnord.red/en/#video)

**PostFuchs comes with no guarantee that it will work correctly.**

## What PostFuchs can do

- **Inbox.** Your network scanner sends scans straight to PostFuchs. You can set up its built-in SFTP receiver in PostFuchs. See the [scanner setup guide](https://github.com/FrankMudhenn/postfuchs/wiki/Letters-and-scanners#send-scans-straight-to-postfuchs). You can also upload PDFs and photos from your phone in PostFuchs, or have a scanner save PDFs to a folder that PostFuchs watches. A separate inbox takes older documents without creating outstanding payments.
- **Reading and understanding letters.** Text recognition runs on your own server. If you enable [AI analysis](https://github.com/FrankMudhenn/postfuchs/wiki/AI-and-costs), your provider reads the sender, date, type, amounts, deadlines and contract details from the letter. You choose the AI provider (Anthropic or OpenAI) and enter your key in PostFuchs. PostFuchs flags anything it is unsure about, and you can correct everything by hand.
- **[Archive](https://github.com/FrankMudhenn/postfuchs/wiki/Archive).** You can search all your letters. PostFuchs tags them and groups related letters together. A bill and its reminders go in the same group, whichever order you scan them in.
- **[Payments](https://github.com/FrankMudhenn/postfuchs/wiki/Payments).** Find payments by deadline or letter date, with the recipient, IBAN and payment reference. If a GiroCode is available, you can scan it with your banking app. You can put payments aside for later or mark them as paid. If you settled several payments to the same recipient with one bank transfer, you can record them as a single payment. PostFuchs warns you about paying twice and suggests the remaining amount after a reminder.
- **[Tasks](https://github.com/FrankMudhenn/postfuchs/wiki/Tasks).** You can see tasks with dates and deadlines in your list of things to do. You can create your own tasks and add notes to a letter with a reminder to come back to it.
- **[Senders](https://github.com/FrankMudhenn/postfuchs/wiki/Senders-and-contracts).** See who writes to you, with all their letters and your payment history. If a sender you know suddenly gives different bank details, PostFuchs warns you.
- **Contracts and insurance.** See what you have, who it is with, what it costs and which letters go with it.
- **Tidying up and backing up.** You can restore letters from the bin, see how much storage you are using and [back up to a NAS](https://github.com/FrankMudhenn/postfuchs/wiki/Backup).
- **On your phone.** Use PostFuchs on your home network as a web app you can install.

## What happens to your letters

- PostFuchs runs in your home. Your letters, database and archive are stored on your server.
- PostFuchs sends the contents of a letter to the AI provider you selected so it can analyse the letter. Anything you put in the `privat` inbox is never sent to a provider. For a letter you have already imported, choose “Make private”. Putting an exact copy of the original file in the private inbox also marks the existing letter as private. A new scan may create a separate letter. You cannot recall anything already sent to a provider.
- PostFuchs never changes your originals and never transfers money itself.

Everyone in your household can still read [private letters](https://github.com/FrankMudhenn/postfuchs/wiki/Private-letters). For separate mail, use two installations.

## Versions

For everyday use, choose the [latest stable release](https://github.com/FrankMudhenn/postfuchs/releases/latest). Use sample letters when testing the development branch, `main`.

[Changelog](CHANGELOG.md#english) · [Install a prebuilt image by digest](https://github.com/FrankMudhenn/postfuchs/wiki/Installing-with-Docker#prebuilt-image) · [Update PostFuchs](https://github.com/FrankMudhenn/postfuchs/wiki/Updating)

## Looking ahead to 2027

These plans for 2027 may change.

- **Ask your letters (planned).** PostFuchs searches your letters at home for your question, sends only matching passages to the AI and names the letter the answer comes from.
- **Email in and out (planned).** Without a mailbox of its own, PostFuchs is meant to accept documents shared from your phone and emails from a Thunderbird add-on, and hand replies to letters to your mail program as drafts for you to send yourself.
- **Separate post in one instance (under consideration, work has not started).** Two people manage their post in the same PostFuchs without seeing each other's.

## Try it out

All accounts in a [household](https://github.com/FrankMudhenn/postfuchs/wiki/Household) share the same letters, payments and tasks. You can try PostFuchs without a scanner or an AI key.

1. [Install PostFuchs with Docker](https://github.com/FrankMudhenn/postfuchs/wiki/Installing-with-Docker). The guide walks you through creating the four data folders and using the prebuilt image or building from source.
2. [Create your first account](https://github.com/FrankMudhenn/postfuchs/wiki/Getting-started#create-the-first-account) before sharing the address. If you sign in from another device, [set up HTTPS first](https://github.com/FrankMudhenn/postfuchs/wiki/HTTPS-at-home).
3. [Try a sample letter](https://github.com/FrankMudhenn/postfuchs/wiki/Getting-started#try-it-from-start-to-finish). [Set up a backup](https://github.com/FrankMudhenn/postfuchs/wiki/Backup) before adding real letters.

### Installation with AI help

Give your assistant the [English installation summary](llms.en.txt) and the [prompt from the user guide](https://github.com/FrankMudhenn/postfuchs/wiki/Installing-with-Docker#installation-with-ai-help). Enter passwords and keys yourself. Keep those and your setup code out of the chat.

## Development

Development, containers and CI use Node.js 26. The version for development is in `.nvmrc`.

```sh
npm install
npm run dev
```

Afterwards, <http://localhost:5173> guides you through creating your first account when you first open it. Look for the setup code in the output of `npm run dev`.

## Licence

PostFuchs is licensed under the GNU Affero General Public License, version 3 or later (AGPL).
You can use, share and change PostFuchs.
If you share a modified version or offer it to others as an online service, you must also offer them the source code under the same licence.

Copyright (C) 2026 FrankMudhenn. Read the full text in [`LICENSE`](LICENSE). The [latest release](https://github.com/FrankMudhenn/postfuchs/releases/latest) includes a package inventory with licence information.

## Buy me a few tokens

PostFuchs is free and built with paid AI tools. If you like, you can chip in through Liberapay. [Buy me a few tokens](https://liberapay.com/Frank).

## Find out more

- [User guide with screenshots and step-by-step instructions](https://github.com/FrankMudhenn/postfuchs/wiki/Getting-started)
- [Set up HTTPS with a reverse proxy](https://github.com/FrankMudhenn/postfuchs/wiki/HTTPS-at-home)
- [Set up your calendar](https://github.com/FrankMudhenn/postfuchs/wiki/Tasks#see-a-date-in-your-own-calendar)
- [Back up and restore your letters](https://github.com/FrankMudhenn/postfuchs/wiki/Backup)
- [Report a security vulnerability privately](https://github.com/FrankMudhenn/postfuchs/security/advisories/new)

<p align="center">
  <img src="assets/branding/maskottchen.png" alt="The PostFuchs mascot" width="220">
</p>
