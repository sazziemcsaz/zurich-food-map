# Zürich food map

A phone-first map and list of restaurants in Zürich. Notion holds the data. A daily GitHub Action turns it into a static site on GitHub Pages.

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

## Set up

1. **Notion:** create an internal integration with "Read content" only. Connect it to Places, Visits and Dishes.
2. **Google Cloud:** enable Maps JavaScript API and create a key. Restrict it to that API and to `https://<user>.github.io/*` and `http://localhost:8000/*`. Cap map loads at 300 a day.
3. **GitHub:** Settings > Pages > Source: **GitHub Actions**. Then Settings > Secrets and variables > Actions:
   - Secret `NOTION_TOKEN`
   - Variable `GOOGLE_MAPS_KEY` (a variable, because browsers can see this key anyway)
4. Actions > Publish map > **Run workflow**.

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

- GitHub pauses schedules after 60 days without repository activity. Re-enable it under Actions > Publish map.
- New Notion columns need to be added in `sync/transform.mjs` before they appear.
