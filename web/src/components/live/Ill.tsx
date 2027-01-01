import type { LiveResponse } from "../../types";
import { AMBULANCE } from "../../lib/ambulance";
import { lasting } from "../../lib/board";
import type { SiteForm } from "../../lib/question";
import { countryOf } from "../../lib/question";
import { Drawer } from "../ui/Drawer";

interface Props {
  form: SiteForm;
  where: string;
  answer: LiveResponse | null;
  /** Minutes since somebody opened it. */
  since: number;
  onStep: (what: string) => void;
  onClose: () => void;
}

const dial = (number: string) => `tel:${number.replace(/[^\d+]/g, "")}`;

/** What to do while somebody is ill from the heat. It needs no connection. */
export function Ill({ form, where, answer, since, onStep, onClose }: Props) {
  const ambulance = AMBULANCE[countryOf(form)];
  const own = form.contact.trim();
  const at = answer?.site ? `${answer.site.lat.toFixed(4)}, ${answer.site.lon.toFixed(4)}` : "";
  return (
    <Drawer title="Someone is ill from the heat" done="Close" onClose={onClose} wide>
      <div className="mx-auto max-w-[1100px]">
        <p className="ill-time" role="timer">
          {since < 1 ? "Started just now" : `Started ${lasting(since)} ago`}
        </p>
        <ol className="ill">
          <li>
            <h2>Call an ambulance first</h2>
            <p>Confused, slurring, fainting, having a fit, or very hot to the touch: this is heat stroke, and it can kill.</p>
            <p className="ill-calls">
              {ambulance && (
                <a className="ill-call" href={dial(ambulance)} onClick={() => onStep("Someone ill: ambulance called")}>
                  Call {ambulance}
                </a>
              )}
              {own && own !== ambulance && (
                <a className="ill-call ill-call-own" href={dial(own)} onClick={() => onStep("Someone ill: site number called")}>
                  Site: {own}
                </a>
              )}
              {!ambulance && !own && <b>Call your local ambulance number.</b>}
            </p>
            <p>
              Say “heat stroke” and where you are: {where}
              {at && <span className="text-mid"> ({at})</span>}. Send someone to the gate.
            </p>
          </li>
          <li>
            <h2>Cool them now, do not wait</h2>
            <ul>
              <li>Carry them into the shade or a cool room.</li>
              <li>Take off the helmet, boots and outer clothes.</li>
              <li>Put them in cold water, or keep pouring cold water over the whole body.</li>
              <li>Ice or wet cloths on the head, neck, armpits and groin. Fan them.</li>
            </ul>
            <button type="button" className="btn mt-3" onClick={() => onStep("Someone ill: cooling started")}>
              Cooling has started
            </button>
          </li>
          <li>
            <h2>Stay with them</h2>
            <ul>
              <li>Keep cooling until the ambulance takes over.</li>
              <li>Nothing to drink unless they are fully awake.</li>
              <li>If they stop breathing, start CPR.</li>
            </ul>
          </li>
          <li>
            <h2>If it is milder</h2>
            <p>
              Headache, dizziness, cramps, feeling sick or weak: stop work, rest in the shade, cool down and sip water. If
              it gets worse, or is no better within 15 minutes, call the ambulance. They do not go back to work in the heat
              today.
            </p>
          </li>
        </ol>
        <p className="mt-8 max-w-[90ch] border-t border-rule pt-4 text-sm text-mid">
          Drafted from the first-aid advice of NIOSH and OSHA in the United States. Have your site’s doctor or first-aider
          check these steps and the numbers before the season.
        </p>
      </div>
    </Drawer>
  );
}
