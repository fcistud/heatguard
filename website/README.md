# HeatGuard documentation website

A self-contained, static documentation site for HeatGuard. Plain HTML + one shared
`styles.css` + a tiny `app.js` (theme toggle + mobile nav). No build step, no framework, no
bundler. The only network dependency is a Google Fonts `<link>`; everything else works over
`file://`.

## Pages

| File | Page |
|---|---|
| `index.html` | Overview: what HeatGuard does, who is at risk, where the project stands |
| `problem.html` | The problem: the midday bans, what they leave out, what is known to help |
| `solution.html` | What it does: the shift plan, the crew card, the report on last summer |
| `science.html` | How it works: heat stress, limits, new arrivals, how a plan is chosen, the record |
| `data.html` | Data and research: sources with their licences, the studies, the gaps |
| `roi.html` | What we claim: the hours table, what it costs an employer, what we have withdrawn |
| `faq.html` | FAQ |
| `roadmap.html` | Roadmap: what we need to learn before we build more |
| `glossary.html` | Glossary |

`scripts/public_numbers.py` writes the table in `roi.html` and every `data-figure` in these pages, and a
test fails when they are out of date. Don't type those figures by hand. Check anything else against
[what we claim](../docs/ROI_AND_CLAIMS.md).

Shared assets: `styles.css` (light + dark themes via CSS variables) and `app.js` (theme
toggle persisted to `localStorage`, mobile nav drawer).

## View locally

Just open the file — no server needed:

```bash
open index.html          # macOS
xdg-open index.html      # Linux
start index.html         # Windows
```

Or, if you prefer to serve it (any static server works):

```bash
python3 -m http.server 8080   # then visit http://localhost:8080
```

## Theme

The site defaults to **dark**. On the first visit it respects your operating-system
`prefers-color-scheme`; after that your choice (from the sidebar toggle) is remembered in
`localStorage` under the key `heatguard-theme`.

## Deploy to GitHub Pages

All links are **relative**, so the site deploys unchanged. Two common options:

**Option A — publish the `/website` folder from `main`:**

1. Push this repo to GitHub.
2. Repo → **Settings → Pages**.
3. Source: **Deploy from a branch**. Branch: `main`, folder: `/website` (if `/website` is not
   offered, use the `/docs` option below or move the files).
4. Save. The site appears at `https://<user>.github.io/<repo>/`.

**Option B — GitHub Actions (any folder):**

Add `.github/workflows/pages.yml`:

```yaml
name: Deploy docs site
on:
  push:
    branches: [main]
permissions:
  contents: read
  pages: write
  id-token: write
jobs:
  deploy:
    runs-on: ubuntu-latest
    environment:
      name: github-pages
      url: ${{ steps.deployment.outputs.page_url }}
    steps:
      - uses: actions/checkout@v4
      - uses: actions/configure-pages@v5
      - uses: actions/upload-pages-artifact@v3
        with:
          path: website
      - id: deployment
        uses: actions/deploy-pages@v4
```

Then set repo → **Settings → Pages → Source: GitHub Actions**.

Because there is no build step and every internal link is relative, the same files work over
`file://`, from a local static server, and from any GitHub Pages sub-path.
