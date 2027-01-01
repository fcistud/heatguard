# Website

Two static pages, with their styles and scripts inside, their typefaces in `fonts/` and their pictures in `img/`:
`index.html`, and `trial.html`, which says what a trial involves and prints on two sheets. The API serves them at
`/`, next to the live board and the planner at `/dashboard/`.

The board at the top works. It plays one recorded day that the engine worked out, 17 May 2025 in Dubai, and
is a small copy of the real one in `web/src/components/live`.

To see it with working links, run `uv run scripts/run_demo.sh` from the repository root and open
<http://localhost:8000/>.

## Before you publish it

- **Give it a contact address** at deployment: `scripts/deploy-gcp.sh --contact YOUR_ADDRESS`, or
  `HEATGUARD_CONTACT` on a server of your own. The contact links stay hidden until you do.
- **Read `trial.html` as a promise.** It says what we do before a crew sees the board, and what ends a trial. Change
  whatever you can't keep to.
- **Change the address in `og:image`** if the site moves. It is the picture a shared link shows, and it
  has to be a full address.

## When you change it

- **Don't type figures in by hand.** `python scripts/public_numbers.py` writes the board's day, the heat
  maps, the city table and the table of bans. Figures in the text carry a `data-figure` attribute, and
  `tests/test_public_numbers.py` fails if one of them stops matching the engine.
- **Check new wording** against [what we claim](../docs/ROI_AND_CLAIMS.md) and run
  `python scripts/check_guardrail_copy.py`.
- **Keep the board like the real one.** The same test compares their colours, shapes and sounds.
- **Take new pictures** when the board or the planner changes.
  - The board, in a replay of that day with the three tasks of the default form, Hindi and Urdu, the alarm on and
    full screen: at 08:18 on a tablet, 1280 × 800 (`board-tablet.webp`), and at the 10:00 stop on a phone,
    390 × 844 (`board-phone.webp`).
  - The default Dubai form on "Last summer's hottest", with the site name "Tower 4", six new arrivals and a
    made-up phone number: the planner at 1440 × 1102 (`planner.webp`) and 390 × 858 (`planner-phone.webp`),
    the printed notice (`notice-*.webp`) and the printed season report (`report-*.webp`).
  - The top of this page at 1200 × 630 (`share.png`).

The typeface is [Archivo](https://github.com/Omnibus-Type/Archivo), under the licence in
`fonts/archivo-OFL.txt`. The board's words in other languages use Noto Sans, under the licence in
`fonts/noto-OFL.txt`. Those three files hold only the letters of these words, so make new ones if a
translation changes. Until you do, a new letter shows in the visitor's own font.
