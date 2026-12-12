<p align="center">
  <img src="assets/branding/readme-banner.png" alt="PostFuchs: a fox wearing glasses sorts letters into a filing box" width="760">
</p>

[Deutsch](README.de.md) · **English**

# PostFuchs

PostFuchs reads your scanned letters, tags them and files them away. It shows you what you need to pay, who to pay and by when. You can see the letter right alongside those details.

The [user guide](docs/wiki/Home.md) is available in English and German. For help translating the German installation instructions, see [Installation with AI help](#installation-with-ai-help).

## What PostFuchs can do

- **Inbox.** Your network scanner sends scans straight to PostFuchs. You can set up its built-in SFTP receiver in PostFuchs. See the [scanner setup guide (in German)](docs/scanner-einrichten.md). You can also upload PDFs and photos from your phone in PostFuchs, or have a scanner save PDFs to a folder that PostFuchs watches. A separate inbox takes older documents without creating outstanding payments.
- **Reading and understanding letters.** Text recognition runs on your own server. An AI provider then reads the sender, date, type, amounts, deadlines and contract details from the letter. You choose the AI provider (Anthropic or OpenAI) and enter your key in PostFuchs. PostFuchs flags anything it is unsure about, and you can correct everything by hand.
- **Archive.** You can search all your letters. PostFuchs tags them and groups related letters together. A bill and its reminders go in the same group, whichever order you scan them in.
- **Payments.** Find payments by deadline or letter date, with the recipient, IBAN and payment reference. If a GiroCode is available, you can scan it with your banking app. You can put payments aside for later or mark them as paid. If you settled several payments to the same recipient with one bank transfer, you can record them as a single payment. PostFuchs warns you about paying twice and suggests the remaining amount after a reminder.
- **Tasks.** You can see tasks with dates and deadlines in your list of things to do. You can create your own tasks and add notes to a letter with a reminder to come back to it.
- **Senders.** See who writes to you, with all their letters and your payment history. If a sender you know suddenly gives different bank details, PostFuchs warns you.
- **Contracts and insurance.** See what you have, who it is with, what it costs and which letters go with it.
- **Tidying up and backing up.** You can restore letters from the bin, see how much storage you are using and [back up to a NAS](docs/sicherung.md).
- **On your phone.** Use PostFuchs on your home network as a web app you can install.

## What happens to your letters

- PostFuchs runs in your home. Your letters, database and archive are stored on your server.
- PostFuchs sends the contents of a letter to the AI provider you selected so it can analyse the letter. Anything you put in the `privat` inbox is never sent to a provider. For a letter you have already imported, choose “Make private”. Putting an exact copy of the original file in the private inbox also marks the existing letter as private. A new scan may create a separate letter. You cannot recall anything already sent to a provider.
- PostFuchs never changes your originals and never transfers money itself.

Read more about [how PostFuchs works](docs/konzept.md).

## Status

For important documents, use the latest stable version listed under [GitHub Releases](https://github.com/FrankMudhenn/postfuchs/releases). Until the first release is available, try PostFuchs with sample letters only.

Open PostFuchs over HTTPS when entering your AI key from another device. Over HTTP, someone monitoring the connection can see your key. A reverse proxy encrypts the connection to your browser. [Run PostFuchs behind a reverse proxy](docs/betrieb-hinter-proxy.md)

## Versions

[Changelog](CHANGELOG.md) · [Installing a prebuilt image by digest](docs/versionen.md) (in German)

`main` is the development branch. If a release lists a Docker image for your computer, you can install it using the published digest. The steps under “Try it out” cover building from source. [Update to a new version](docs/betrieb.md#auf-eine-neue-fassung-aktualisieren)

## Looking ahead to 2027

This is on the plan for 2027. These are intentions, not promises.

- **Ask your letters (planned).** PostFuchs searches your letters at home for your question, sends only matching passages to the AI and names the letter the answer comes from.
- **Email in and out (planned).** Without a mailbox of its own, PostFuchs is meant to accept documents shared from your phone and emails from a Thunderbird add-on, and hand replies to letters to your mail program as drafts for you to send yourself.
- **Separate post in one instance (under consideration, work has not started).** Two people manage their post in the same PostFuchs without seeing each other's.

## Try it out

One instance is one shared household: every account sees the same post, payments and tasks. If two of you want to keep your post separate, simply run two instances today – one each.

1. Get the repository with `git clone https://github.com/FrankMudhenn/postfuchs.git` and go to the `postfuchs` folder. To use a release, check out its Git tag, for example `git checkout v1.0.0`.
2. Copy `.env.example` to `.env`.
3. Create the four folders under `postfuchs-daten/` and give ownership to the account with ID 1000.
4. Start PostFuchs with `docker compose up -d --build`.
5. Open <http://localhost:3000> and create the first account straight away with the setup code from `docker compose logs postfuchs`.

The [guide to running PostFuchs yourself](docs/betrieb.md) gives you every command and shows you how to check each step.

### Installation with AI help

The detailed installation instructions are in German. An AI assistant can translate them for you while it helps you set up PostFuchs step by step. Give it [`llms.en.txt`](llms.en.txt) and the repository address. The [guide to installation with AI help](docs/installation-mit-ki.md) has a prompt to copy and rules for the assistant. Always enter keys and passwords yourself and keep them out of the chat.

Development, containers and CI use Node.js 26. The version for development is in `.nvmrc`.

```sh
npm install
npm run dev
```

Afterwards, <http://localhost:5173> guides you through creating your first account when you first open it. Look for the setup code in the output of `npm run dev`.

If you open PostFuchs from another device on your home network, set up HTTPS. [Set up HTTPS](docs/betrieb-hinter-proxy.md)

## Licence

PostFuchs is licensed under the GNU Affero General Public License, version 3 or later (AGPL).
You can use, share and change PostFuchs.
If you share a modified version or offer it to others as an online service, you must also offer them the source code under the same licence.

Copyright (C) 2026 FrankMudhenn. Read the full text in [`LICENSE`](LICENSE). See also the [licences of the components PostFuchs uses](docs/lizenzen.md).

## Buy me a few tokens

PostFuchs is free and built with paid AI tools. If you like, you can chip in through Liberapay. [Buy me a few tokens](https://liberapay.com/Frank).

## Find out more

- [User guide in English and German](docs/wiki/Home.md) with screenshots and step-by-step instructions

### Further reading in German

- [Run PostFuchs yourself](docs/betrieb.md) for setup, updates and home network security
- [Installation with AI help](docs/installation-mit-ki.md)
- [How PostFuchs works](docs/konzept.md) for the project's aims, workflow and privacy
- [Architecture and software stack](docs/architektur.md)
- [Run PostFuchs behind a reverse proxy](docs/betrieb-hinter-proxy.md)
- [Set up your scanner](docs/scanner-einrichten.md)
- [Set up your calendar](docs/kalender-einrichten.md)
- [Back up and restore](docs/sicherung.md)
- [Browser tests](docs/browser-tests.md)
- [Commands and rules for contributors](CLAUDE.md)
- [Report security vulnerabilities](SECURITY.md)

<p align="center">
  <img src="assets/branding/maskottchen.png" alt="The PostFuchs mascot" width="220">
</p>
