[Contents](Home.md) · [Deutsch](KI-und-Kosten.md)

# Set up AI and check costs

You can import, search and file letters without an AI key. When you run an analysis, PostFuchs can add the sender, a summary, deadlines, tasks and payments. Always check the results against the letter.

**What leaves your server?** Your chosen provider receives a searchable PDF containing page images and recognised text. It also receives the names of folders where PostFuchs may file letters automatically. Your notes and other letters are excluded, as are [private letters](Private-letters.md).

## Decide when to send letters first

Go to **Settings** → **AI provider** → **When letters are sent to AI**. Your choice applies to the whole household.

- **You want to review each letter.** Turn off **Analyse letters automatically** before saving an API key. Wait for confirmation. Letters already approved by hand stay approved and analysis in progress will finish.
- **You want time to set letters aside.** Save a value such as `60` under **Waiting time before analysis (minutes)**. The clock starts when the letter arrives, even while automatic analysis is off. Changing the waiting time also affects letters already waiting.
- **You want automatic analysis.** It is on by default. With the default **0 minutes**, letters can go out immediately after text recognition once a key is available. If you turn it back on with letters waiting, PostFuchs shows how many are due now and how many later. Check these counts before choosing **Turn on**. They can include old letters.

## Set up a provider

1. Under **Provider and model**, choose Anthropic or OpenAI and a suitable model. PostFuchs will not switch to the other provider if your choice is unavailable.
2. Create a dedicated API key for PostFuchs with your chosen provider. Enter it only in your PostFuchs interface over HTTPS or directly on the server and select **Save API key**. Keep it out of chats. PostFuchs then displays only the last four characters.
3. **Check connection** requests model information from the provider without sending a letter. The first analysis will tell you if there is enough credit.

## Approve a letter

| What do you want to do? | Where to do it |
| --- | --- |
| Analyse a waiting letter | Under **Status** on the letter, choose **Analyse** or, during the waiting time, **Analyse now**. |
| Analyse several waiting letters | Tick letters in **Archive**, review the **Basket** and select **Analyse**. This skips letters already analysed. |
| Repeat an analysis | On the letter, choose **Analyse again**. Check the provider shown. If the choice is unclear or has changed, reload before confirming. Your corrections are kept. |

The choice **at the time of sending** determines who gets the letter. If someone changes providers after you approve a letter, it can go to the new provider. Switching alone does not repeat completed analyses.

## What does it cost?

The provider charges your account for analysis. Repeating an analysis can cost money too. Under **Estimated analysis costs**, you can see monthly estimates for each provider in US dollars. PostFuchs uses reported usage and a price list. If prices are missing, you may see **unknown** or **at least**. Check your provider’s bill for the actual charges.

For **Analysis paused**, start by [checking the reason](Troubleshooting.md).

---

[Contents](Home.md) · [Manage accounts and passwords](Household.md)
