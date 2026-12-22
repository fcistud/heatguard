# Landing page

One static page: `index.html` with its styles and script inside, plus three screenshots in `img/`. The
API serves it at `/`, next to the dashboard at `/dashboard/`.

To see it with working links, run `uv run scripts/run_demo.sh` from the repository root and open
<http://localhost:8000/>.

## Before you publish it

- **Add a contact address.** Put it in `<meta name="contact" content="">` near the top of the page. The
  "Talk to us" links stay hidden until you do.
- **Don't type figures in by hand.** `python scripts/public_numbers.py` writes the city data and the
  table. Figures in the text carry a `data-figure` attribute, and `tests/test_public_numbers.py` fails
  if one of them stops matching the engine.
- **Check new wording** against [what we claim](../docs/ROI_AND_CLAIMS.md) and run
  `python scripts/check_guardrail_copy.py`.

The screenshots come from the dashboard with the default Dubai form. Take new ones when that view
changes.
