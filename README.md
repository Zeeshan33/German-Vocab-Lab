# German Word Tracker

Photograph German text on your phone. The page sends the picture to Gemini, saves every word it finds, and keeps a count when a word shows up again.

## You still add these

1. A free Gemini API key, stored as the script property `GEMINI_API_KEY`.
2. A Google Sheet named **German Word Tracker**.
3. A web app deployment from your Google account.

Nothing in this repo calls Gemini or creates the sheet. The key never goes in these files.

## Files to paste into Apps Script

- `Code.gs`
- `Index.html` (the file in Apps Script must be named `Index`)
- `appsscript.json`

`tests/` stays in the git repo. Do not paste it into Apps Script.

## Setup

### 1. Create a free Gemini key

Open [Google AI Studio](https://aistudio.google.com/apikey) and create an API key. Do not add a billing account if you want to stay on the free tier. Keep the key for step 4.

The free tier has daily limits. Flash-Lite currently allows far more free requests than Flash. Google may use free-tier requests, including these photos, to improve its products.

### 2. Create the sheet

In Google Drive, create a blank spreadsheet named **German Word Tracker**.

### 3. Add the script

In that spreadsheet, open **Extensions → Apps Script**.

- Replace the contents of `Code.gs` with `Code.gs` from this repo.
- Click **+**, choose **HTML**, and name the file `Index`. Paste in `Index.html`. The `.html` suffix is added for you.
- Click the gear (**Project settings**) and turn on **Show "appsscript.json" manifest file in editor**. Replace that file with `appsscript.json` from this repo.

The manifest sets the timezone to Europe/Berlin and the web app to run as you, visible only to you.

### 4. Save the key

Still in **Project settings**, under **Script properties**, add:

| Property | Value |
| --- | --- |
| `GEMINI_API_KEY` | the key from step 1 |

There is no `XAI_API_KEY`. Photos go to Gemini.

### 5. Move older rows once

In the Apps Script editor, choose the function **`migrateLegacyPhotos`** in the toolbar and click **Run**. Approve the permissions if Google asks.

The first run copies existing photo rows into **Uploads** and **Occurrences**. Rows that share a date and time become one upload, with an empty description and an id that starts with `import-`. Running it again does nothing.

You can skip this if the Words tab is still empty. The next photo runs the same migration before it saves, if you have not run it yourself.

### 6. Deploy

1. **Deploy → New deployment**.
2. Click the gear next to Select type and choose **Web app**.
3. Execute as: **Me**.
4. Who has access: **Only myself**.
5. Click **Deploy** and allow the requested permissions.

Google asks for access to your spreadsheets, to Drive, and to connect to an external service. A saved photo stays in your Drive, and its link is stored in the Photo column. If reading the photo fails, that temporary file is moved to trash.

Copy the web app URL and open it on your phone while you are signed in to the same Google account.

The first open creates a **Words** tab if the spreadsheet does not already have one. The first photo, or the migration, creates **Uploads** and **Occurrences**.

### After you change the code

**Deploy → Manage deployments → pencil → Version: New version → Deploy.** The URL stays the same.

If this update is replacing an older script that only had the Words tab, paste the new files, run **`migrateLegacyPhotos`** once, then deploy a new version.

## What gets saved

**Words** stays one row per German word. The columns stay in this order, and the script finds them by these names:

`Date` · `Time` · `German` · `English` · `Article` · `Example` · `Source` · `Exact words count increase` · `Words count increase in photo`

Do not rename or reorder those columns.

- **Exact words count increase** (column H when the sheet still has the original order) is how many photos contained that word. One photo adds 1, even if the word is printed three times.
- **Words count increase in photo** (column I in that same order) is the total number of visible copies across those photos. A word seen once, then three times in the next photo, becomes 2 and 4.
- **Source** is `photo` for a word first seen in a picture, or `lookup` for a word added from Ask LLM.

Those two numbers are written from the Occurrences tab. They are not formulas.

**Uploads** is one row per photo. Before each photo, type a title such as Chapter 1. The Uploads screen lists Title, Date, Time, and Words found, plus a View button for the saved photo. Open a row to see that photo’s words under the title.

`Upload ID` · `Date` · `Time` · `Description` · `Words found` · `Words added` · `Title` · `Photo`

`Upload ID` stays on the sheet so each photo stays linked to its words. The page shows **Title** instead.

**Game History** is created the first time someone saves a player name or a wrong answer:

`Date` · `Time` · `Player` · `Direction` · `German` · `English` · `Chosen`

A name-only row is stored when a player is saved. Each wrong answer adds another row for that player. `Direction` is `de-en` or `en-de`. The games do not change the Words tab.

**Occurrences** links a photo to each word in it:

`Upload ID` · `German` · `Count`

`Count` is how many times that word appears in that one photo. A word’s total is the sum of its Count cells. The number of uploads is how many of those rows it has.

The page has five screens: **All words**, **Uploads**, **Capture**, **German → English**, and **English → German**. All words is the first tab and the screen that opens by default. Capture is last on the first row of tabs. Opening Capture asks for the password `DE123`. Capture then asks for a title and has no search box. Search on Uploads and All words matches the title, German (with or without the article), English, example sentences, and photo descriptions. `ä` matches `ae` and `a`, and the same for `ö` / `oe` / `o`, `ü` / `ue` / `u`, and `ß` / `ss`.

**German → English** shows a saved German word and three English meanings from the sheet. **English → German** does the reverse. Both games reuse the words already loaded for All words, skip a row with an empty German or English cell, and need at least three rows with different answers. After a choice, the page marks the result, shows the example sentence, and keeps a session score. The first game visit asks for a name and stores that player, plus later wrong answers, on the **Game History** tab. The games do not change Words rows or the two count columns.

On All words only, if the typed word is not itself a saved German word, the search field shows **Ask LLM**. A longer word or an example sentence can still match the search; the button stays available until that exact word is saved. Ask LLM sends the typed word to Gemini, appends one Words row with the German dictionary form, English meaning, article, and example sentence, and shows that word immediately. If the same word is already saved, the page uses the saved row and does not ask Gemini again. A looked-up word starts with no photo counts. The Uploads screen does not have this button.

## Older photos

Before this version, a repeated word updated one Words row and kept only the latest date and time. Migration can put that row into only one imported upload. The copy total in **Words count increase in photo** is kept. **Exact words count increase** becomes the number of imported uploads for that word, which is 1 when the older repeats had already been folded onto a single row. New photos after this update each get their own upload, so both counts grow again.

## Change the model

`MODEL` at the top of `Code.gs` is `gemini-3.5-flash-lite`. That model reads images, answers a one-word lookup quickly, and has a larger free-tier quota than `gemini-3.8-flash`. If it is busy, the script tries `FALLBACK_MODEL`, currently `gemini-3.1-flash-lite`. Edit those lines, then deploy a new version.

## Limits

- Printed text is read more reliably than blurry photos or handwriting.
- The free Gemini tier has daily limits. Flash-Lite is the default because Flash models are often busy and capped near 20 requests a day. When a limit is hit, the page says so.
- Words that are not German are skipped.
- The phone does not keep its own copy of the list.
