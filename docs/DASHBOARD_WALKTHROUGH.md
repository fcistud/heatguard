# Showing HeatGuard to someone

A guide to the live board and the planner for anyone who demonstrates them. Allow twelve minutes.

Ask before you show. How does the site handle the heat today? Who tells the crew to stop, and how? What
happened on the worst day last summer? If they don't have the problem, there is no point in a demo. If they
do, use their site and their shift, not ours.

Start it with `uv run scripts/run_demo.sh` and open <http://localhost:5173/dashboard/>.

## 1. Live board (four minutes)

It opens on the board, for Dubai. Choose **Change site, hours or tasks** and put theirs in. When it is cool
or late there, choose **Replay a hot day**, which plays one from last summer.

- **The signal** is what the crew should be doing this minute, and the countdown says until when. Press
  **Turn on the alarm**, then **Full screen**, and stand it across the room. Ask who on their site would
  need to see it, and from where.
- **The four signs below** give the time of the next work, drink, rest and stop. In a replay, press one or
  drag along the day to go there.
- **A stop** keeps sounding and blinking until somebody presses **Everyone has stopped**. Ask who that would
  be.
- **The heat line** says where the figure comes from and how far off it can be. Type a reading into **Enter
  a meter reading** to show the board change at once.
- **New arrivals** have a timetable of their own. Pick them from the list on the board.
- **The record** at the bottom downloads as a spreadsheet.

The alarm needs a page that stays open on a screen that stays on. After a reload, it needs one tap on the page.
Only the English words are checked.

## 2. Season report (four minutes)

Open **Season report**. Enter their city, usual hours, breaks and jobs with them.

- **The headline** says how often their usual shift went past published heat limits. Ask: "Does that
  match what you remember?"
- **The large chart** is their summer: hours across, days down, darker where it was hotter. The outlines
  are the shift that would have fitted best and the midday ban. On the coast the heat often starts early
  in the morning, and in May.
- **Hours inside limits** compares their shift as it is, the same hours with the hard jobs in the cooler
  part, and the shift moved.
- **Print or save PDF** gives them two pages to take away. **Copy link** opens the same question on
  another screen.

Any other location needs live weather: set `HEATGUARD_LIVE_WEATHER=1` before you start.

## 3. Shift plan (four minutes)

Open **Shift plan**. The site and jobs carry over.

- **The chart** has a row for each day, with the planned shift on it. Choose a day to see it in detail.
  The plan never uses banned hours.
- **The shift sheet** gives the job for each part of the day, the rest in each hour, and the highest
  meter reading that each part can take. Ask if they own a meter and who reads it. **Print a sheet for
  the readings** gives the supervisor something to fill in.
- **Hours inside limits, by choice** shows what each of their own limits costs. This is where you learn
  what they can't change: lighting, transport, noise, pours, prayer times.
- **New arrivals** get a shorter day that builds up over five days, or a week in Singapore. On some days no
  hour is cool enough for them, and the plan says so. Ask how the site starts people off today.
- **Notice for the crew** prints the day on one page, or copies it as text for a phone. Only the English
  is checked.
- **Run these hours on the live board** puts a day's plan on the board.

Without live weather this uses a sample forecast from June 2026, for Dubai, Abu Dhabi, Riyadh and Doha.

## 4. The engine view (only if they ask how it works)

Add `#engine` to the address. It shows one day, hour by hour: the heat, the limits, the ban and the
reason for each piece of advice. A safety manager or a researcher may want this. Most people don't.

## What not to say

- That the board makes a site safe, or that green means safe. It says what published limits allow for a
  healthy crew at our best estimate of the heat.
- That it saves lives, money or output. We haven't measured any of them.
- That the record protects them from a fine or proves that the crew rested. It shows what was advised.
- That they will gain hours. A site that works through the heat today loses some.
- That the translations are ready, apart from English.

[What we claim](ROI_AND_CLAIMS.md) has the figures you can use, and why the old ones are withdrawn.

## Questions you will get

**"We can't start at four."** Set their earliest start and look at the plan again. Any cooler hour helps.

**"Our people want the hours."** Take this seriously. Fewer hours can mean less pay. Ask how pay works
and whether other work is available indoors or in shade.

**"Is the heat figure right?"** It is an estimate. For the coming days it was within 2 °C 88% of the time
against 14 weather stations, and 79% of the time against 31 heat meters in Singapore. For right now, with an
airport's report, it was within 1 °C 71% of the time at 21 Gulf weather stations. It was too cool when it was
hottest. Offer to compare it with a meter on their site. That is the cheapest first step we have.

**"What if the connection drops?"** The board goes on with its last timetable and says since when. If the page
is closed or the phone locks, the alarm stops. Use a screen that stays on.

**"Is it a siren?"** No. It is as loud as the phone, tablet or speaker it runs on. Try it on their site with
the plant running before anyone relies on it.

**"Why not just buy a meter?"** They should. A basic one costs under £200, and the plan needs it. But a
meter says when to stop, not when to start. On 30 past forecasts, a meter at today's times fitted 3.7
hours a day inside the limits. Our plan and a meter fitted 4.8.

**"Does the inspector accept this?"** We don't know. It helps them keep to the ban. It is not legal advice.

**"What does it cost?"** We haven't set a price. Ask what they pay for now to deal with the heat.
