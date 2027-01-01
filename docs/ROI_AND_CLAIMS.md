# What we claim, and what we don't

This page is the rule for anything we publish: the landing page, the docs, a deck, an email to a
customer. If a figure isn't here, don't quote it.

It replaces the June 2026 version, which reported a return of 3–10× and about 1,900 lives saved.
Neither holds up. Both are withdrawn, and the reasons are below.

## What we say

| Claim | What it rests on | Always add |
|---|---|---|
| In Dubai in summer 2025, an ordinary shift put each person past published heat limits for **720 of 1,096 scheduled hours**. None of them were banned hours, and **173** came before 15 June, when the ban starts. | Our engine on recorded weather | The city, the summer, the shift and the kind of work |
| Moving that shift to cooler hours fits **4.6 hours a day inside the limits instead of 2.7**. | Our engine on recorded weather | "Of 8 scheduled", that it is a calculation, not a trial, and that a plan made from a forecast gains less |
| In Dubai in summer 2025, published limits left no time for heavy work in the sun for **9.5 hours** of an average day. The midday ban covers 2.5. | Our engine on recorded weather | That it is a calculation, and that lighter work has more time |
| With readings from **14 weather stations** instead of our own weather, moving the shift added **0.6 to 1.8 hours** a day inside the limits. | [The station check](#checked-against-weather-stations) | "In seven Gulf cities", and that sunlight still came from our weather |
| Our heat estimate was **within 2 °C 88% of the time** against those stations. | The same check | That a building site can differ from an airport |
| On **30 real forecasts** in autumn 2026, our shift times and a heat meter fitted **4.8 hours a day inside the limits**. A meter at today's times fitted **3.7**. | [The forecast test](#checked-against-heat-meters-and-past-forecasts) | "At 13 Gulf weather stations", and that it is a calculation |
| Against **31 government heat meters** in Singapore, our heat estimate was **within 2 °C 79% of the time**. | The same test | That it read 1.1 °C too cool when it was hottest |
| For right now, the live board's heat figure was **within 1 °C 69% of the time** at 21 Gulf weather stations, and 64% of the time at 31 government heat meters in Singapore. From the forecast alone it was 64% and 51%. With a meter on the spot, read every hour, it was 84% and 74%. | [The board's test](#how-close-the-boards-figure-for-right-now-is) | That it was still too cool when it was hottest, so a site needs its own meter, and that the stations report neither WBGT nor sunlight |
| Held against a log of readings at the same spot, the board passes our three marks in **49 of 58 summers** at Gulf weather stations when each hour's reading is typed in, and in **8** from the weather alone. At **17 heat meters in Singapore** it passes in none. | [The meter check](#against-a-sites-own-meter-log) | That a weather station is the easier test, and that the site's meter decides |
| In summer 2024, Qatar's own law would have stopped **214 of the 848 hours** of an ordinary Doha shift. | [Our engine and Qatar's rule](#what-qatars-own-rule-stops) | That it is a calculation, and that the rule has to be read off a meter on site |
| HeatGuard never plans outdoor work in banned hours. The live board shows stop for as long as a ban is on. | The code, and tests that fail if it does not | That it goes by the dates we last checked, those of summer 2026. A site has to check each year's decree |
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
- **The weather** is one recorded summer from Open-Meteo, which is modelled, not measured on a site.
- **A real plan gains less.** These figures use the weather as it turned out. When we planned from past
  forecasts instead, a site with a heat meter kept 83% of the gain
  ([how we tested that](#checked-against-heat-meters-and-past-forecasts)).

`scripts/public_numbers.py` writes the table. A test fails if the engine stops agreeing with it.

### What Qatar's own rule stops

Five Gulf states ban fixed hours, so a shift that keeps clear of them loses nothing to the law. Qatar
also stops outdoor work whenever the WBGT is above 32.1 °C, at any hour. On our weather for summer 2024:

- An ordinary Doha shift would have lost **214 of its 848 hours** to that rule, or two hours a day.
- The best shift between 04:00 and 20:00 would have lost 182. Moving the day helps little there.
- With night work until 04:00, the best shift would have lost 5.

Our heat figure is too cool at Doha's airports, so the real loss was probably larger.

## Checked against weather stations

We swapped our temperature, humidity and wind for hourly readings from every weather station within
45 km that reported all summer (NOAA's public archive), and worked out the same days again. The hours
are at today's times → with the shift moved. Hours that a station did not report are left out of both columns,
so ours can differ by 0.1 h from the table above.

<!-- stations:start -->
| City | Station | Our weather | Station readings | Our heat minus theirs |
|---|---|---:|---:|---:|
| Dubai | Dubai Intl | 2.8 → 4.6 h | 2.8 → 4.3 h | −0.1 °C |
| Dubai | Sharjah Intl | 2.8 → 4.6 h | 3.1 → 4.9 h | +0.3 °C |
| Dubai | Al Maktoum Intl | 2.8 → 4.6 h | 3.5 → 5.1 h | +0.6 °C |
| Abu Dhabi | Al Bateen | 2.5 → 4.0 h | 2.7 → 4.0 h | 0.0 °C |
| Abu Dhabi | Abu Dhabi Intl | 2.5 → 4.0 h | 3.6 → 4.9 h | +1.0 °C |
| Riyadh | King Khalid Intl | 5.9 → 6.8 h | 5.9 → 6.8 h | +0.4 °C |
| Doha | Doha Intl | 3.0 → 3.8 h | 2.2 → 2.8 h | −0.9 °C |
| Doha | Hamad Intl | 3.0 → 3.8 h | 2.6 → 3.3 h | −0.5 °C |
| Doha | Umm Said | 3.0 → 3.8 h | 3.0 → 3.7 h | −0.1 °C |
| Kuwait City | Kuwait Intl | 4.8 → 5.5 h | 4.1 → 5.3 h | −0.3 °C |
| Kuwait City | Ali Al Salem | 4.8 → 5.5 h | 4.8 → 5.8 h | +1.0 °C |
| Muscat | Muscat Intl | 2.8 → 4.1 h | 2.3 → 3.3 h | −0.5 °C |
| Manama | Bahrain Intl | 2.2 → 3.1 h | 1.9 → 2.6 h | −0.4 °C |
| Manama | Dhahran (King Abdulaziz) | 2.2 → 3.1 h | 3.9 → 4.7 h | +1.8 °C |
<!-- stations:end -->

- **Moving the shift helps on every station's readings**, by 0.6 to 1.8 hours a day. On our own weather
  it is 0.7 to 1.8.
- **Our heat figure is rough.** Between 04:00 and 20:00 it was within 1 °C of the station 62% of the
  time, and within 2 °C 88% of the time.
- **It reads too cool at the Doha, Muscat and Bahrain airports**, most of all before nine in the morning.
  Our hours are too generous there. Quote the airport's figures for those cities, not ours.
- **It reads too hot inland**, as at Al Maktoum and Abu Dhabi airports, where more work fits than we say.
- **In Dubai**, the usual shift went past the limits for 603 to 704 hours on the three airports'
  readings, and moving it fitted about half as much work again. On our weather it is two thirds.

What it can't settle:

- Sunlight still came from our weather, because these stations don't report it.
- Weather models may already use airport readings, so a site far from an airport could do worse.
- An airport is open and breezy. A building site often isn't. Dhahran is across the sea from Manama.

`scripts/station_check.py` repeats all of this.

## Checked against heat meters and past forecasts

The station check left two questions. Is our figure right where a real heat meter stands? And does a
plan made from a forecast still hold when the day comes?

### Heat meters

Singapore's government runs 31 outdoor heat meters and
[publishes what they read](https://data.gov.sg/datasets/d_87884af1f85d702d4f74c6af13b4853d/view). We compared them with
our figure on five days of every month of 2026, from 07:00 to 19:00.

- **On average ours was 0.9 °C too hot.** It was within 1 °C of the meter 51% of the time, and within
  2 °C 79% of the time.
- **It was too cool when it was hottest.** When a meter read 32 °C or more, ours was 1.1 °C lower on
  average.
- **Three days of a site's own readings help, but not in the hottest hours.** With the correction that
  the form asks for, ours was within 2 °C of the meter on the next two days 84% of the time. When the
  meter read 32 °C or more, ours was still 1.4 °C lower. So a corrected plan still needs a meter.

### Plans made from forecasts

We took the forecast that live plans use, as it stood on each of 30 days from 20 September 2026, for the
places where 13 Gulf weather stations stand, and planned the next three days from it. Then we scored the
plans on what the stations read. This is the work that fits inside the limits, per person per day, if the
crew rests by the heat at the station. On a site, a heat meter would show that.

| Shift | Hours inside the limits |
|---|---:|
| Today's times | 3.7 h |
| Our plan, made from the forecast | 4.8 h |
| Our plan, had the weather been known in advance | 5.0 h |

- **Every station gained**, by 0.6 to 1.5 hours a day.
- **A plan needs a meter.** If nobody reads one, 9% of the planned work falls past the limits, or 0.5 hours a
  day, although the plan then acts half a degree early. A crew that works straight through today's shift is
  past them for 4.3 hours.
- **A meter alone isn't enough.** It says when to stop, not when to start. That is the difference
  between 3.7 and 4.8 hours.
- **The forecast failed in Muscat.** It was 2.0 °C too cool, and 36% of the planned work was past the
  limits. Don't run a plan there without a meter.
- **Correct our figure only if it is 1 °C or more out**, on average over three days of readings. In Muscat
  that cut the planned work past the limits from 41% to 24%, and the plan promised 4.6 hours instead of 6.4,
  much closer to the 3.5 the crew could keep. Smaller corrections did no good. These are plans for a site with
  a meter, which don't act early.
- **The forecast itself** was within 2 °C of the station 90% of the time a day ahead, and 85% of the time
  three days ahead.

Hours in this table are again for a crew that rests by the heat at the station:

<!-- forecasts:start -->
| Station | Forecast heat minus theirs | Planned work past the limits, if nobody reads a meter | Today's times | Our plan | Weather known in advance |
|---|---:|---:|---:|---:|---:|
| Dubai Intl | 0.0 °C | 5% | 3.4 h | 4.5 h | 4.8 h |
| Sharjah Intl | +0.1 °C | 5% | 3.7 h | 5.0 h | 5.2 h |
| Al Maktoum Intl | −0.2 °C | 2% | 4.0 h | 5.5 h | 5.7 h |
| Al Bateen | +0.1 °C | 9% | 3.2 h | 4.1 h | 4.5 h |
| Abu Dhabi Intl | +0.3 °C | 7% | 4.3 h | 5.0 h | 5.6 h |
| King Khalid Intl | −0.1 °C | 1% | 6.8 h | 7.7 h | 7.7 h |
| Doha Intl | −0.5 °C | 17% | 2.4 h | 3.2 h | 3.3 h |
| Hamad Intl | +0.2 °C | 6% | 3.1 h | 3.7 h | 4.0 h |
| Umm Said | −0.4 °C | 8% | 3.2 h | 3.9 h | 4.3 h |
| Kuwait Intl | −0.3 °C | 5% | 5.4 h | 6.8 h | 7.0 h |
| Muscat Intl | −2.0 °C | 36% | 2.4 h | 3.8 h | 3.8 h |
| Bahrain Intl | −0.2 °C | 12% | 2.5 h | 3.5 h | 3.6 h |
| Dhahran (King Abdulaziz) | −0.3 °C | 8% | 3.6 h | 5.1 h | 5.3 h |
<!-- forecasts:end -->

**In Singapore** we scored the same plans on 30 of the meters, for a day shift from 08:00 to 17:00 that
could move between 06:00 and 20:00. Today's times fit 4.6 hours. One shift a day does no better, at 4.2.
A shift split by a long break fits 6.6.

What these tests can't settle:

- At the Gulf stations, sunlight still came from our weather.
- All 30 days came after the summer bans had ended. Midsummer could turn out differently.
- Singapore is cloudier than the Gulf, and its meters don't stand on building sites.
- Our calculation assumes a smaller black globe than a standard meter has. In strong sun the standard
  one reads higher.

Only a meter on a building site can settle the first question, and a basic one costs under £200.
`scripts/instrument_check.py` repeats the tests without the network. `scripts/fetch_instruments.py`
collects the data again.

## How close the board's figure for right now is

The live board starts from the newest forecast and corrects it with whatever is measured nearby. We ran the
board's own code at places that have an instrument, as if each were a site, and compared the two in every half
hour of the working day. In the Gulf that was 21 weather stations between 3 and 50 km from an airport, from
May to September of 2024, 2025 and 2026. In Singapore it was the 31 government heat meters on 60 days of 2026,
each worked out from the others. We chose the board's numbers on the Gulf's summer of 2025. The other two
summers and Singapore only tested them.

<!-- now:start -->
| Place, and where the figure came from | Within 1 °C | Within 2 °C | Average error | Within 1 °C when it was 32 °C or more |
|---|---:|---:|---:|---:|
| Gulf: the forecast alone | 64% | 90% | 1.0 °C | 63% |
| Gulf: with the nearest airport's last report | 69% | 91% | 0.9 °C | 67% |
| Gulf: with a meter on the spot, read every hour | 84% | 97% | 0.6 °C | 86% |
| Singapore: the forecast alone | 51% | 79% | 1.3 °C | 34% |
| Singapore: the highest of the three nearest meters | 64% | 90% | 0.9 °C | 53% |
| Singapore: with a meter on the spot, read every hour | 74% | 94% | 0.7 °C | 62% |
<!-- now:end -->

- **An airport's report helps a little**, and more when the airport is close. A report up to three hours old
  still did better than the forecast alone.
- **Singapore's meters help more**, because they measure WBGT itself. The board takes the highest of the three
  nearest, so that it errs towards the hotter reading.
- **A meter on the spot helps most, if it is read every hour.** Read every three hours, the board was within
  1 °C 78% of the time in the Gulf. Read once, at noon, it was 71%, hardly better than without a meter. These
  figures leave out the half hours of the readings themselves, where the board only repeats the meter.
- **The board learns from earlier days.** Without what the readings of the last 30 days showed, 84% would
  have been 81%.
- **Averaging several weather models doesn't help.** We tried it in December 2026: ECMWF with the German, French
  and Canadian models. It did better on the summer of 2025, which we chose it on, and no better on 2026. That
  trial is not in this repository. The board stays with ECMWF.
- **It was still too cool when it was hottest**: by 0.5 °C in the Gulf with the airport's report, and by 0.7 °C
  in Singapore, even with a meter read every hour. Part of that comes from picking out the instrument's highest
  readings. In the half hours that the board itself put at 32 °C or more, it was 0.0 °C off on average in the
  Gulf. A supervisor has to watch the crew as well as the board.

### Why the board acts half a degree early

An estimate is sometimes too low, and then the board gives more work than the limits allow. So without a fresh
reading, the board and the plan for the coming days act as if it were 0.5 °C hotter. After a reading the margin
starts from nothing and comes back over an hour. A plan for a site that says it reads a meter every hour leaves it
out.

This is how often the board's minutes of work an hour differed from what the instrument's own reading allows, at
the Gulf stations over the three summers. Each cell is for light, moderate and heavy work.

<!-- margin:start -->
| The board | More work than the limits allow | Less work than they allow |
|---|---:|---:|
| On its estimate as it stands | 12% / 17% / 15% | 7% / 11% / 10% |
| **Acting 0.5 °C early, as it does** | 7% / 9% / 8% | 14% / 20% / 17% |
| Acting 1 °C early | 4% / 5% / 5% | 22% / 30% / 26% |
| **As it does, with a meter on the spot read every hour** | 3% / 5% / 5% | 11% / 17% / 15% |
<!-- margin:end -->

- **The margin nearly halves the half hours with too much work**, and nearly doubles those with too little.
- **A whole degree would cost far more than it saves**: about three half hours lost for each one put right.
- **A meter does better than any margin.** It cuts both.

What this can't settle:

- At the Gulf stations, sunlight came from our weather on both sides, so an error of ours in sunlight, from
  cloud or dust, doesn't show.
- A station stands in the open. A building site has less wind, and walls and concrete that give off heat.
- Weather models may already use airport readings, so a site far from any airport could do worse.
- The meter in this test is the station's own instrument, so it agrees with itself. A cheap meter on a site has
  errors of its own.

`scripts/now_check.py` repeats it without the network. `scripts/fetch_now_check.py` collects the data again.

### Against a site's own meter log

The **meter check** in the planner takes a log of hourly readings and shows how close the live board would have
come. We set three marks for it before we had seen any site's log:

- the average difference is within 0.5 °C
- at least 70% of the readings are within 1 °C
- of the hours in which the meter reached the stop line, the board missed no more than 5%

A fair test needs 20 days, and 60 hours within a degree of the stop line or above it. We have no site's log yet.
These are public instruments, each read once an hour and held against its next reading. The stop line was 32.1 °C
in the Gulf, as in Qatar's law, and 32 °C in Singapore, where the rules ask for a break every hour.

<!-- logs:start -->
| | 58 summers at Gulf weather stations, weather alone | The same, readings typed in | 31 heat meters in Singapore, weather alone | The same, readings typed in |
|---|---:|---:|---:|---:|
| Average difference | −0.2 °C | 0.0 °C | +0.9 °C | +0.4 °C |
| Readings within 1 °C | 65% | 86% | 44% | 61% |
| Stop hours missed | 12% | 3% | 65% | 54% |
| Stop hours missed by more than 1 °C | 4% | 0% | 21% | 18% |
| Hours that the board stopped and the meter did not | 8% | 8% | 14% | 5% |
| **Logs that pass all three marks** | **8 of 58** | **49 of 58** | **0 of 17** | **0 of 17** |
<!-- logs:end -->

- **In the Gulf, typing the readings in makes the difference.** From the weather alone, the board misses about
  one stop hour in eight.
- **In Singapore the board misses about half of the stop hours, even with the readings typed in.** The heat
  there peaks for a few minutes at a time, when the sun comes through the clouds, and a reading from an hour
  ago can't show that. So the meter decides, and the board never overrules it.
- **The Gulf result flatters us.** A weather station has no heat meter. We worked its WBGT out from its air,
  humidity and wind, with the sunshine of our own weather model. Expect a meter on a site to be harder to match.

`scripts/meter_check.py` repeats it without the network, and makes the two examples on the page.

## What it costs an employer

On the Gulf coast, published limits and a full summer shift don't both fit. In Dubai even the best plan
fits 4.6 of 8 hours. What that means depends on what a site does today:

- **A site that already stops for the heat gains hours.** In Dubai, 253 per person over the summer
  (376 to 629), or about 200 on the airport's own readings.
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
for a return, give them that study.

## What would let us say more

A pilot on a Gulf site that measures:

1. Heat on site with a WBGT meter, against our estimate for the same hours.
2. Hours worked and output per hour, before and after the shift moves.
3. Whether the crew could see and hear the board, and took the rest that it called.
4. Sick calls, clinic visits and stopped work, with new arrivals counted separately.

Until something has been measured, we don't claim it.

## Check it yourself

```bash
python scripts/public_numbers.py     # the hours table
python scripts/instrument_check.py   # heat meters and past forecasts
python scripts/now_check.py          # the live board's figure for right now
python scripts/meter_check.py        # the board against a log of readings
heatguard roi dubai                  # the withdrawn cost model, with the missing cost
pytest tests/test_public_numbers.py  # the published figures still match the engine
```
