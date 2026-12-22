# What we claim, and what we don't

This page is the rule for anything we publish: the landing page, the docs, a deck, an email to a
customer. If a figure isn't here, don't quote it.

It replaces the June 2026 version, which reported a return of 3–10× and about 1,900 lives saved.
Neither holds up. Both are withdrawn, and the reasons are below.

## What we say

| Claim | What it rests on | Always add |
|---|---|---|
| In Dubai in summer 2025, an ordinary shift put each person past published heat limits for **720 of 1,096 scheduled hours**. None of them were banned hours. | Our engine on recorded weather | The city, the summer, the shift and the kind of work |
| Moving that shift to cooler hours fits **4.6 hours a day inside the limits instead of 2.7**. | Our engine on recorded weather | "Of 8 scheduled", and that it is a calculation, not a trial |
| HeatGuard never plans work in banned hours. | The code, and tests that fail if it does | Nothing |
| New arrivals are at the highest risk: 50–70% of outdoor heat deaths happen in the first few days of working in the heat. | [OSHA](https://www.osha.gov/heat) | That these are US figures |
| Rest, shade and water can protect kidneys. At one Nicaraguan sugar mill, new kidney injury among burned-cane cutters fell from 21% to 1% over three harvests. | [Hansson et al. 2025](https://laislanetwork.org/landmark-study-confirms-rest-shade-hydration-and-hygiene-halts-kidney-injuries-among-sugarcane-workers/) | One mill, the group at highest risk, and a programme that supervisors ran on site |
| Heat slows people down: seed-cane cutters at the same mill cut about 3% less for each extra degree of WBGT. | [Hansson et al. 2024](https://academic.oup.com/annweh/article/68/4/366/7609938) | That it is sugarcane, not construction |

We read these studies through abstracts and press releases, not in full. Read the paper before you put
a figure in a grant application or a customer's board pack.

## Hours of work that fit inside the limits

Per person, per day, averaged over one summer. Every shift is 8 hours and avoids the midday ban.

<!-- public-numbers:start -->
| City, summer | Usual shift | Fits at today's times | Fits with the shift moved |
|---|---|---:|---:|
| Dubai, 2025 | 06:00–11:00, 15:00–18:00 | 2.7 h | 4.6 h |
| Abu Dhabi, 2025 | 06:00–11:00, 15:00–18:00 | 2.5 h | 4.0 h |
| Riyadh, 2024 | 06:00–11:00, 15:00–18:00 | 5.9 h | 6.8 h |
| Doha, 2024 | 05:00–10:00, 15:30–18:30 | 3.0 h | 3.8 h |
| Kuwait City, 2024 | 06:00–11:00, 16:00–19:00 | 4.8 h | 5.5 h |
| Muscat, 2024 | 06:00–11:00, 15:30–18:30 | 2.8 h | 4.2 h |
| Manama, 2024 | 06:00–11:00, 16:00–19:00 | 2.2 h | 3.1 h |
<!-- public-numbers:end -->

- **The work** is 3 hours heavy, 3 moderate and 2 light, all in the sun, by people used to the heat.
- **"Fits"** means the work that published hourly limits allow (ACGIH), with a body-temperature check on
  the whole shift (ISO 7933).
- **The moved shift** may start as early as 04:00, end as late as 20:00 and split in two. Many sites
  can't do that because of lighting, noise rules, transport or pours. The dashboard takes a site's own
  limits.
- **The ban** is the 2026 rule, applied to the recorded summer.
- **The weather** is one recorded summer from Open-Meteo, which is modelled, not measured on a site. We
  have not compared our heat estimate with a meter on a Gulf site.

`scripts/public_numbers.py` writes the table. A test fails if the engine stops agreeing with it.

## What it costs an employer

On the Gulf coast, published limits and a full summer shift don't both fit. In Dubai even the best plan
fits 4.6 of 8 hours. What that means depends on what a site does today:

- **A site that already stops for the heat gains hours.** In Dubai, 253 per person over the summer
  (376 to 629).
- **A site that works through the heat loses hours.** Keeping to the limits at today's times costs 720
  hours per person. With the shift moved it costs 467.

We don't know how many sites are in each group. Never show the first figure to a site in the second
group as if it were a saving.

## What we've withdrawn

| Don't say | Why |
|---|---|
| "1,900 lives saved", "100,000 kidney injuries averted", "2 lives per 5,000 workers" | Three guesses multiplied: an assumed injury rate, an effect from Nicaraguan cane cutters and an assumed death rate per injury. For 5 million workers it comes to about nine in ten of all the deaths from any cause that our own source implies in a year. |
| "3–10× return", "pays back in six weeks" | It counted benefits and left out the hours that the signals stop. For 100 people in Dubai those hours are worth $538,000 at the model's own rate, against a claimed benefit of $28,000–44,000. |
| "Productivity up 10–20%" | This rounds +9% and +19% at one mill, which also changed how it cut cane in those years. Nobody has measured output on a Gulf site. |
| "94% fewer kidney injuries" | True only of the group at highest risk at one mill. Acute kidney injury there fell by more than half. |
| "Validated against Nicaragua" | We gave the model the Nicaraguan figures and it returned them. That checks the code, not the claim. |
| "Compliance shield", "proof for inspectors and courts" | The log shows what was advised, not what the crew did, and whoever holds it can rebuild it. We have no evidence that an authority accepts one. |
| "Replaces the midday ban" | The ban is the law. We plan around it. See the [scope guardrail](SCOPE_GUARDRAIL.md). |
| "AI personal risk scores" | The model learned from the output of ISO 7933, so it adds no evidence. Health data about migrant workers in their employer's hands can also be used against them. |

The old cost model is still in the code so that earlier material can be traced (`heatguard roi dubai`).
It now prints the cost it used to leave out.

The same sugar mill has a published economic analysis: $1.02 back for each $1.00 on average over five
years, after losses in the first two, and $1.60 in 2022
([Schlader et al. 2025](https://annalsofglobalhealth.org/articles/10.5334/aogh.4753)). If someone asks
for a return, that is the honest comparison.

## What would let us say more

A pilot on a Gulf site that measures:

1. Heat on site with a WBGT meter, against our estimate for the same hours.
2. Hours worked and output per hour, before and after the shift moves.
3. Whether the crew took the rest that was planned.
4. Sick calls, clinic visits and stopped work, with new arrivals counted separately.

Until something has been measured, we don't claim it.

## Check it yourself

```bash
python scripts/public_numbers.py     # the hours table
heatguard roi dubai                  # the withdrawn cost model, with the missing cost
pytest tests/test_public_numbers.py  # the published figures still match the engine
```
