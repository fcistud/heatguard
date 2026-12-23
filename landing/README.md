# Website

One static page: `index.html`, with its styles and script inside, one typeface in `fonts/` and the
pictures in `img/`. The API serves it at `/`, next to the planner at `/dashboard/`.

To see it with working links, run `uv run scripts/run_demo.sh` from the repository root and open
<http://localhost:8000/>.

## Before you publish it

- **Add a contact address.** Put it in `<meta name="contact" content="">` near the top of the page. The
  contact links stay hidden until you do.
- **Change the address in `og:image`** if the site moves. It is the picture a shared link shows, and it
  has to be a full address.

## When you change it

- **Don't type figures in by hand.** `python scripts/public_numbers.py` writes the heat maps, the city
  table and the table of bans. Figures in the text carry a `data-figure` attribute, and
  `tests/test_public_numbers.py` fails if one of them stops matching the engine.
- **Check new wording** against [what we claim](../docs/ROI_AND_CLAIMS.md) and run
  `python scripts/check_guardrail_copy.py`.
- **Take new pictures** when the planner's look changes. They show the default Dubai form on "Last
  summer's hottest", with the site name "Tower 4", six new arrivals and a made-up phone number: the
  planner at 1440 × 1000 (`planner.webp`) and 390 × 750 (`planner-phone.webp`), the printed notice
  (`notice-*.webp`), the printed season report (`report-*.webp`), and the top of this page at 1200 × 630
  (`share.png`).

The typeface is [Archivo](https://github.com/Omnibus-Type/Archivo), under the licence in
`fonts/archivo-OFL.txt`.
