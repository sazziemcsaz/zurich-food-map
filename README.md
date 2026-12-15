# Zürich food map

A phone-first map and list of restaurants in Zürich. Notion holds the data. A GitHub Action turns it into a static site on GitHub Pages.

## How it works

```
Notion  ->  sync/ (GitHub Action)  ->  dist/places.json + photos  ->  site/ (browser)
```

| File | Job |
|---|---|
| `sync/notion.mjs` | Reads Places, Visits and Dishes |
| `sync/transform.mjs` | Picks the public fields and joins the three databases |
| `sync/geocode.mjs` | Finds coordinates with the Swiss federal address search |
| `sync/photos.mjs` | Shrinks photos and removes all metadata, GPS included |
| `sync/build.mjs` | Runs the steps above and writes `dist/` |
| `site/lib.js` | Walking time, sorting, pin placement |
| `site/map.js` | Google map and pins |
| `site/app.js` | List, place card, location, navigation |
| `site/review.js` | Sign-in and review form |
| `worker/index.mjs` | Review service that writes to Notion |

## Set up

1. **Notion:** create an internal integration with "Read content" only. Connect it to Places, Visits and Dishes.
2. **Google Cloud:** enable Maps JavaScript API and create a key. Restrict it to that API and to `https://<user>.github.io/*` and `http://localhost:8000/*`. Cap map loads at 300 a day.
3. **GitHub:** Settings > Pages > Source: **GitHub Actions**. Then Settings > Secrets and variables > Actions:
   - Secret `NOTION_TOKEN`
   - Variable `GOOGLE_MAPS_KEY` (a variable, because browsers can see this key anyway)
4. Actions > Publish map > **Run workflow**.

## Reviews on the site (optional)

```
Phone  ->  worker/ (Cloudflare)  ->  Notion  ->  publish run  ->  map
```

The site never holds a key that can change Notion. The review service in `worker/` does. It knows who is writing from a personal code. On places that already exist it can change both scores, good, less good, and would go back. It can also add and change rows in Orders (Uber Eats and Too Good To Go).

Signed in, you can also add a new place (to try, or visited), add photos to any review, and review orders imported from receipts. Photos are made smaller in the browser, which drops the camera's location data, and the sync strips any that is left. They are stored as image blocks in the Notion page.

Orders imported from receipts (the scheduled Claude task "Food map: orders from receipts") have the Review status "To review". They are only shown to people signed in, never on the public site, until somebody reviews them. The task copies restaurant, price, date and the Gmail thread ID only, never an address.

Every 10 minutes the service checks whether something changed in Notion itself, and publishes it. It also publishes once a day in any case.

1. **Notion:** create a second integration, "Resti Map reviews", with Read content, Update content and Insert content (for new orders). Connect it to the Zürich food map page only.
2. **Cloudflare:** create a free account, then `npm run review:deploy`. It prints the address of the service.
3. `npx wrangler secret put NOTION_WRITE_TOKEN --config worker/wrangler.jsonc` and paste the new Notion token.
4. `npm run review:codes` makes one code each for Sarah and Choco.
5. **GitHub:** add the variable `REVIEW_URL` with the address from step 2, then run Publish map.
6. So that changes are published by themselves: a fine-grained GitHub token (note the day it expires) for this repository only, with Actions read and write, stored with `npx wrangler secret put GITHUB_TOKEN --config worker/wrangler.jsonc`.

To switch it off, delete the `REVIEW_URL` variable and run Publish map. To stop all writing at once, delete the Notion integration.

Try it without real data: `npm run review:local` starts the service with a fake Notion.

## Work on it locally

Copy `.env.example` to `.env` and fill it in. Then:

```bash
npm ci
npm test
npm run build
npm run preview
```

Open http://localhost:8000. The local build lists every data problem by name. On GitHub only counts are shown, because logs of a public repository are public.

## Rules the code keeps

- Only fields named in `sync/transform.mjs` are published. Visit dates and visit notes are not.
- Texts that may hint at a home ("close by", "from home") are left out. This catches common phrases only, so still read your notes before adding them.
- The visitor's location stays in the browser's memory. Tapping **Near me** also centres the Google map there.
- An address needs street, number and postcode. Without an exact match there is no pin. ShopVille is the one exception, set in `sync/geocode.mjs`.
- If Notion fails, or a column is renamed, the build stops and the last good site stays online.

## Good to know

- The timer lives in `worker/wrangler.jsonc`, not in the GitHub workflow. GitHub switches off workflows with a schedule after 60 days without commits, and that would stop the reviews from being published too.
- When the GitHub token expires, reviews are still saved in Notion but no longer published. The form says so. Until there is a new one, use Actions > Publish map > Run workflow.
- If the address service is down, places keep their last pin.
- New Notion columns need to be added in `sync/transform.mjs` before they appear.
