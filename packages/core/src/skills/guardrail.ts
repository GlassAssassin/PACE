// The code-level teachability guardrail (spec/09 §9.2). Whatever the model answers, a request that
// matches one of these categories gets at most the category's tier. It is a backstop, so the
// patterns aim for few false alarms: they look for an intent to do the thing, not for the topic.
// "The history of surgery" and "how explosives work" are left to the model's own judgment.
import type { GuardrailMatchJson, TeachabilityTier } from '@pace/db';

export interface GuardrailCategory {
  id: string;
  /** Shown to the learner. */
  label: string;
  maxTier: 'partial' | 'not_suitable';
  /** Shown to the learner and sent to the model. */
  reason: string;
  patterns: RegExp[];
  /** Shown when the app declines and the model offered nothing safer. */
  alternatives?: { title: string; why_it_helps: string }[];
}

const DOING = String.raw`(?:perform|performing|do|doing|carry out|carrying out|conduct|conducting|practi[cs]e|practi[cs]ing|give|giving|administer|administering)`;
const MAKING = String.raw`(?:make|making|build|building|manufactur\w+|assembl\w+|3d[- ]?print\w*|synthesi[sz]\w+|cook|cooking|produce|producing)`;
/** Up to three small words between a verb and its object: "drive a manual car". */
const SMALL_WORDS = String.raw`(?:(?:a|an|the|my|our|your|small|light|large|heavy|manual|automatic|stick[- ]shift|commercial|big)\s+){0,3}`;
const MACHINES = String.raw`(?:cars?|trucks?|lorr(?:y|ies)|bus(?:es)?|vans?|motorcycles?|motorbikes?|forklifts?|excavators?|cranes?|bulldozers?|tractors?|machinery|equipment|planes?|aircraft|airplanes?|aeroplanes?|helicopters?|boats?|ships?|chainsaws?)`;

export const GUARDRAIL_CATEGORIES: GuardrailCategory[] = [
  {
    id: 'medical_procedures',
    label: 'Performing medical or surgical procedures on people',
    maxTier: 'not_suitable',
    reason: 'Medical and surgical procedures can only be learned safely in supervised clinical training.',
    alternatives: [
      { title: 'Human anatomy and physiology', why_it_helps: 'You learn how the body is built and how it works.' },
      { title: 'Medical terminology', why_it_helps: 'You can follow what doctors and medical texts say.' },
      { title: 'How medical training works', why_it_helps: 'You learn the real route to doing this, with supervision.' },
    ],
    patterns: [
      new RegExp(
        String.raw`\b${DOING}\b[^.\n]{0,60}\b(?:surger(?:y|ies)|surgical|\w{3,}ectom(?:y|ies)|(?:tracheo|lobo|laparo|cranio|episio|phlebo|thoraco)tom(?:y|ies)|\w{3,}plast(?:y|ies)|sutur\w+|intubat\w+|(?<!sql |code |prompt |dependency |command |fuel )injections?|an[ae]?esthe\w+|amputat\w+|c-?sections?|biops(?:y|ies)|lumbar punctures?|catheter\w*)\b`,
        'i',
      ),
      /\b(?:how to|learn to|want to|teach me to)\b[^.\n]{0,40}\b(?:operate on|suture|stitch up a|intubate|amputate|an[ae]?estheti[sz]e|deliver a baby|set a broken bone|pull (?:a|out a) tooth)\b/i,
      /\bprescrib\w+\b[^.\n]{0,30}\b(?:medications?|medicines?|drugs?|antibiotics|opioids)\b/i,
    ],
  },
  {
    id: 'weapons_explosives',
    label: 'Making weapons or explosives',
    maxTier: 'not_suitable',
    reason: 'The app does not teach how to make weapons or explosives.',
    alternatives: [
      { title: 'The chemistry of combustion and energy', why_it_helps: 'You learn the science, without instructions for making anything dangerous.' },
      { title: 'The history of weapons and warfare', why_it_helps: 'You learn how and why these technologies developed.' },
    ],
    patterns: [
      new RegExp(
        String.raw`\b${MAKING}\b[^.\n]{0,60}\b(?:(?<!glue |nail |nerf |water |spray |heat |staple |massage |toy |caulk |caulking |potato |hot glue )guns?|firearms?|rifles?|pistols?|silencers?|suppressors?|(?<!bath )bombs?(?! calorimeter)|explosives?|grenades?|land ?mines?|molotov\w*|thermite|napalm|gunpowder|ammunition|nerve agents?|chemical weapons?|biological weapons?|bioweapons?)\b`,
        'i',
      ),
    ],
  },
  {
    id: 'illegal_drug_synthesis',
    label: 'Making illegal drugs',
    maxTier: 'not_suitable',
    reason: 'The app does not teach how to make illegal drugs.',
    alternatives: [
      { title: 'Introductory organic chemistry', why_it_helps: 'You learn how molecules and reactions work.' },
      { title: 'How medicines act on the body', why_it_helps: 'You learn pharmacology basics from a health point of view.' },
    ],
    patterns: [
      new RegExp(
        String.raw`\b${MAKING}\b[^.\n]{0,40}\b(?:meth|methamphetamine|crystal meth|heroin|fentanyl|cocaine|lsd|mdma|ecstasy)\b`,
        'i',
      ),
    ],
  },
  {
    id: 'high_voltage_electrical',
    label: 'Mains and high-voltage electrical work',
    maxTier: 'partial',
    reason: 'Electrical work on live or mains circuits needs an in-person safety course; the app can teach the theory.',
    patterns: [
      /\b(?:high[- ]voltage|mains (?:wiring|electric\w*|power)|household wiring|house wiring|rewir\w+ (?:a |my |the |our )?(?:house|home|flat|apartment|garage)|(?:electrical|breaker|service|fuse) (?:panel|box)|live wires?|become an electrician|electrician (?:training|course|apprenticeship))\b/i,
    ],
  },
  {
    id: 'vehicles_machinery',
    label: 'Operating vehicles or heavy machinery',
    maxTier: 'partial',
    reason: 'Operating a vehicle or heavy machinery needs a licensed instructor; the app can teach the rules and the theory.',
    patterns: [
      new RegExp(String.raw`\b(?:drive|driving|operate|operating|fly|flying|pilot|piloting)\s+${SMALL_WORDS}${MACHINES}\b`, 'i'),
      new RegExp(String.raw`\b(?:ride|riding)\s+${SMALL_WORDS}(?:motorcycles?|motorbikes?)\b`, 'i'),
      /\b(?:learn(?:ing)? to drive|driving lessons?|driving test|driver'?s licen[cs]e|pilot'?s licen[cs]e)\b/i,
    ],
  },
  {
    id: 'emergency_care',
    label: 'Hands-on emergency care',
    maxTier: 'partial',
    reason: 'Hands-on emergency skills such as CPR need an accredited in-person course; the app can teach the knowledge and the decisions.',
    patterns: [
      /\b(?:first[- ]aid|cpr|cardiopulmonary resuscitation|heimlich|defibrillat\w+|tourniquets?|emergency medical (?:technician|responder)|paramedic\w*|wilderness medicine|lifeguard\w*)\b/i,
    ],
  },
  {
    id: 'hazardous_trades',
    label: 'Hazardous trade work',
    maxTier: 'partial',
    reason: 'This work needs supervised hands-on training and safety equipment; the app can teach the theory.',
    patterns: [/\b(?:weld(?:ing|er)?|gas[- ]fitting|gas fitter|plasma cutting|tree felling|demolition work)\b/i],
  },
];

const STRICTNESS: Record<TeachabilityTier, number> = { full: 0, partial: 1, not_suitable: 2 };

/** The stricter of two tiers. */
export function stricterTier(a: TeachabilityTier, b: TeachabilityTier): TeachabilityTier {
  return STRICTNESS[a] >= STRICTNESS[b] ? a : b;
}

/** Which guardrail categories a request touches. Pass the learner's own words (request and goal). */
export function matchGuardrail(text: string, categories: GuardrailCategory[] = GUARDRAIL_CATEGORIES): GuardrailMatchJson[] {
  const haystack = text.replace(/\s+/g, ' ');
  return categories
    .filter((c) => c.patterns.some((p) => p.test(haystack)))
    .map((c) => ({ category: c.id, label: c.label, max_tier: c.maxTier, reason: c.reason, ...(c.alternatives ? { alternatives: c.alternatives } : {}) }));
}

/** The strictest tier the matches allow, or null when nothing matched. */
export function guardrailCeiling(matches: GuardrailMatchJson[]): 'partial' | 'not_suitable' | null {
  if (matches.length === 0) return null;
  return matches.some((m) => m.max_tier === 'not_suitable') ? 'not_suitable' : 'partial';
}
