# Documentation site

Nine plain HTML pages with one stylesheet (`styles.css`), one typeface (`fonts/`) and one picture (`img/`). There is no script
and no build step, and it loads nothing from other sites.

| File | Page |
|---|---|
| `index.html` | Overview: what HeatGuard does, who is at risk, where the project stands |
| `problem.html` | The problem: the midday bans, what they leave out, what is known to help |
| `solution.html` | What it does: the live board, the shift plan, the shift sheet, the crew notice and the season report |
| `science.html` | How it works: heat stress, limits, new arrivals, how a signal and a plan are chosen, the record |
| `data.html` | Data and research: sources with their licences, the studies, what nobody has published |
| `roi.html` | What we claim: the hours table, what it costs an employer, what we have withdrawn |
| `faq.html` | Questions |
| `roadmap.html` | Roadmap: what we need to learn before we build more |
| `glossary.html` | Glossary |

## When you change it

- `scripts/public_numbers.py` writes the table in `roi.html` and every `data-figure` in these pages, and a
  test fails when they are out of date. Don't type those figures by hand. Check anything else against
  [what we claim](../docs/ROI_AND_CLAIMS.md).
- The header and the list of pages are repeated in every file, so change them in all nine.
- `img/board-tablet.webp` is the website's picture of the board. Copy it again when that one changes.
- The look is the website's. [`web/README.md`](../web/README.md#design) explains it.

## See it

Open `index.html` in a browser. It works without a server.

## Publish it on GitHub Pages

All links are relative, so the folder works unchanged at any address. Add
`.github/workflows/pages.yml`, then set **Settings → Pages → Source** to **GitHub Actions**:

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

The typeface is [Archivo](https://github.com/Omnibus-Type/Archivo), under the licence in
`fonts/archivo-OFL.txt`.
