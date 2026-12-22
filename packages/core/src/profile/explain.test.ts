import { describe, expect, it } from 'vitest';
import { checkExplanations, profileExplainOutput, type ProfileExplainInput, type ProfileExplainOutput } from './explain';

const FACT = 'Over 30 ideas, you remembered those taught with the rule first better: 80% across 15 ideas against 53% across 15 taught with an example first.';
const EFFECT = 'Lessons written from now on would do this; lessons already written stay as they are.';
const input: ProfileExplainInput = {
  proposals: [
    {
      proposal_id: 'p1',
      trait_id: 'sequencing',
      field: 'sequencing',
      from: 'Start new ideas with an example, then the rule',
      to: 'Start new ideas with the rule, then an example',
      verdict: { kind: 'experiment', label: 'suggestive', facts: [FACT, EFFECT], basis: 'A comparison inside the learner’s own lessons. An early result, not proof.' },
    },
    {
      proposal_id: 'p2',
      trait_id: 'session_shape',
      field: 'session_minutes',
      from: 'Plan sessions at the length you said',
      to: 'Plan sessions of about 15 minutes',
      verdict: { kind: 'behavior_rule', label: 'suggestive', facts: ['In 12 study sessions, answers late in a session went less well than early ones.', 'Lessons planned from now on would be sized for the shorter length.'], basis: 'A pattern in the learner’s own sessions.' },
    },
  ],
  learner: { tone: 'neutral' },
};

const honest = (over: Partial<ProfileExplainOutput['explanations'][number]>[] = []): ProfileExplainOutput =>
  profileExplainOutput.parse({
    explanations: [
      {
        proposal_id: 'p1',
        headline: 'Start with the rule, then an example',
        what_changes_md: 'New ideas would open with the rule and then show an example. Lessons already written stay as they are.',
        why_md: 'Over 30 ideas, the ones taught with the rule first came back more often: 80% across 15 ideas against 53% across 15. It looks that way so far; it is an early result.',
        why_am_i_seeing_this: 'Your own lessons compared the two ways, and one came back more often.',
        undo_note: 'Saying no is fine, and you can undo it at any time.',
        ...over[0],
      },
      {
        proposal_id: 'p2',
        headline: 'Plan shorter sessions',
        what_changes_md: 'Sessions would be planned at about 15 minutes. You can still study for as long as you like.',
        why_md: 'In 12 study sessions, answers late in a session went less well than early ones. That is what was seen, not why.',
        why_am_i_seeing_this: 'The app noticed a pattern late in your sessions and is asking first.',
        undo_note: 'You can undo this from this page whenever you like.',
        ...over[1],
      },
    ],
    learner_note_md: '',
    warnings: [],
  });

describe('what the engine may say about a suggested change', () => {
  it('passes honest wording that keeps to the facts', () => {
    expect(checkExplanations(honest(), input)).toEqual([]);
  });

  it('wants exactly one explanation for each suggestion, in order, with its id copied', () => {
    const one = honest();
    one.explanations.pop();
    expect(checkExplanations(one, input)).toEqual([expect.stringMatching(/exactly one for each of the 2 proposals/)]);
    const three = honest();
    three.explanations.push({ ...three.explanations[0]!, proposal_id: 'p3' });
    expect(checkExplanations(three, input)[0]).toMatch(/exactly one for each of the 2 proposals/);
    const swapped = honest([{ proposal_id: 'p2' }, { proposal_id: 'p1' }]);
    expect(checkExplanations(swapped, input)).toEqual([expect.stringMatching(/explanations\[0\]\.proposal_id: must be "p1"/), expect.stringMatching(/explanations\[1\]\.proposal_id: must be "p2"/)]);
  });

  it('refuses a number code did not give it: a difference worked out, a count from another suggestion, a percentage out of nowhere', () => {
    expect(checkExplanations(honest([{ why_md: 'The rule-first ideas came back 27 points more often, so far. You can undo this.' }]), input)).toEqual([expect.stringMatching(/the number 27 is not in verdict\.facts/)]);
    // 12 is a fact of the second suggestion, not of the first.
    expect(checkExplanations(honest([{ why_md: 'Over 12 sessions this looked better so far. You can undo this.' }]), input)).toEqual([expect.stringMatching(/the number 12 is not in verdict\.facts/)]);
    expect(checkExplanations(honest([{}, { why_md: 'Late answers went less well so far, by about a third or 33 percent.' }]), input)).toEqual([
      expect.stringMatching(/explanations\[1\]: the number 33 is not/),
      expect.stringMatching(/explanations\[1\]: "third" is a number in words that is not in verdict\.facts/),
      expect.stringMatching(/explanations\[1\]: no percentage is in verdict\.facts/),
    ]);
    // A number from the suggestion's own name is allowed.
    expect(checkExplanations(honest([{}, { headline: 'Plan sessions of about 15 minutes' }]), input)).toEqual([]);
  });

  it('refuses a number however it is written: in words, as a ratio, in full-width digits, as a fraction sign', () => {
    const why = (text: string, n = 0) => checkExplanations(honest(n === 0 ? [{ why_md: text }] : [{}, { why_md: text }]), input);
    expect(why('The rule-first ideas came back twenty-seven points more often, so far.')).toEqual([expect.stringMatching(/"twenty", "seven" are numbers in words/)]);
    expect(why('Late answers went less well so far, in about half of the sessions.', 1)).toEqual([expect.stringMatching(/"half" is a number in words/)]);
    expect(why('Late answers went less well so far: ninety per cent of the time.', 1)).toEqual([expect.stringMatching(/"ninety"/), expect.stringMatching(/no percentage/)]);
    expect(why('So far the rule first looks 15x better across the ideas.')).toEqual([expect.stringMatching(/"5x" makes a ratio/)]);
    expect(why('So far the rule first looks twice as good.')).toEqual([expect.stringMatching(/"twice"/)]);
    expect(why('So far it came back many times more often.')).toEqual([expect.stringMatching(/"times more" makes a ratio/)]);
    expect(why('So far it came back ２７ points more often.')).toEqual([expect.stringMatching(/the number 27 is not/)]);
    expect(why('So far it came back in ½ of the ideas.')).toEqual([expect.stringMatching(/the numbers 1, 2 are not/)]);
    // A numbered list is not a number, and 1,200 is 1200.
    expect(checkExplanations(honest([{ what_changes_md: '1. New ideas would open with the rule.\n2. Then an example.' }]), input)).toEqual([]);
    const big: ProfileExplainInput = { ...input, proposals: [{ ...input.proposals[0]!, verdict: { ...input.proposals[0]!.verdict, facts: ['Over 1,200 reviews, the rule first came back more often.', EFFECT] } }] };
    const one = honest([{ why_md: 'Over 1200 reviews, the rule first came back more often, so far.' }]);
    one.explanations.pop();
    expect(checkExplanations(one, big)).toEqual([]);
  });

  it('refuses pressure, certainty and rating the learner', () => {
    expect(checkExplanations(honest([{ what_changes_md: 'You should switch: new ideas would open with the rule.' }]), input)).toEqual([expect.stringMatching(/"should" presses the learner/)]);
    expect(checkExplanations(honest([{ why_md: 'This proves the rule first works better for you. You can undo it.' }]), input)).toEqual([expect.stringMatching(/"proves" states the result as certain/)]);
    expect(checkExplanations(honest([{}, { why_md: 'Your scores drop late in a session. You can undo this.' }]), input)).toEqual([expect.stringMatching(/"scores" rates the learner/)]);
    expect(checkExplanations(honest([{ why_am_i_seeing_this: 'We recommend this because it definitely helps.' }]), input)).toHaveLength(2);
  });

  it('is not got round by Markdown, a line break, an adverb or a curly quote', () => {
    const what = (text: string) => checkExplanations(honest([{ what_changes_md: text }]), input);
    for (const text of ['You really should switch to the rule first.', 'You\nshould switch to the rule first.', 'You **should** switch to the rule first.', 'I recommend the rule first.', 'We’d recommend the rule first.', 'It’s best to open with the rule.', 'You’d better open with the rule.'])
      expect(what(text), text).toEqual([expect.stringMatching(/presses the learner/)]);
    for (const text of ['This is proof that the rule first works.', 'It is certain that the rule first works.', 'This clearly shows the rule first works.', 'We know this works for you.'])
      expect(what(text), text).toEqual([expect.stringMatching(/states the result as certain/)]);
  });

  it('lets an honest hedge through: "not proof", "too early to say for sure", "nothing you have to do"', () => {
    const why = (text: string) => checkExplanations(honest([{ why_md: text }]), input);
    for (const text of ['This is not proof; it is an early result.', 'It is too early to say for sure.', 'This does not prove anything yet.', 'It is not proven, only what was seen so far.', 'There is no guarantee it will help.', 'There is nothing you have to do.', 'You do not need to decide today.', 'The pattern is fairly weak so far.'])
      expect(why(text), text).toEqual([]);
    // A "not" further back does not excuse a claim.
    expect(why('Not only that, this proves the rule first works.')).toEqual([expect.stringMatching(/"proves"/)]);
    expect(why('You must not wait: the rule first is better so far.')).toEqual([expect.stringMatching(/"must" presses/)]);
  });

  it('refuses setting the learner beside other people', () => {
    const why = (text: string, n = 1) => checkExplanations(honest(n === 0 ? [{ why_md: text }] : [{}, { why_md: text }]), input);
    expect(why('Most learners do better with shorter sessions, and so far so do you.')).toEqual([expect.stringMatching(/"Most learners" sets the learner beside other people/)]);
    expect(why('So far you are below average late in a session.')).toEqual([expect.stringMatching(/"below average"/)]);
    expect(why('Compared with others, your late answers went less well so far.')).toEqual([expect.stringMatching(/"Compared with others"/)]);
    // Comparing two ways of teaching, in the learner's own lessons, is the point.
    expect(why('Your own lessons compared the two ways, and so far the rule first came back more often.', 0)).toEqual([]);
  });

  it('holds the headline to 8 words and the "why am I seeing this" line to 25', () => {
    expect(checkExplanations(honest([{ headline: 'Start every new idea with the rule and then an example of it' }]), input)).toEqual([expect.stringMatching(/headline: 13 words; at most 8/)]);
    // Joining words with hyphens or dashes does not make them one word.
    expect(checkExplanations(honest([{ headline: 'Start-every-new-idea-with-the-rule—and-then-an-example' }]), input)).toEqual([expect.stringMatching(/headline: 11 words; at most 8/)]);
    expect(checkExplanations(honest([{ why_am_i_seeing_this: Array.from({ length: 26 }, () => 'word').join(' ') }]), input)).toEqual([expect.stringMatching(/why_am_i_seeing_this: 26 words; at most 25/)]);
  });

  it('wants every suggestion to say it can be undone, in the line that is for that', () => {
    expect(checkExplanations(honest([{ undo_note: 'Saying no is fine.' }]), input)).toEqual([expect.stringMatching(/undo_note: must say that the change can be undone/)]);
    // Said somewhere else is not enough, and "the reverse" is not an undo.
    expect(checkExplanations(honest([{ undo_note: 'Saying no is fine.', why_md: 'It looks that way so far. You can undo it.' }]), input)).toEqual([expect.stringMatching(/undo_note: must say/)]);
    expect(checkExplanations(honest([{ undo_note: 'Lessons would do the reverse: the rule first.' }]), input)).toEqual([expect.stringMatching(/undo_note: must say/)]);
    expect(checkExplanations(honest([{ undo_note: 'This cannot be undone.' }]), input)).toEqual([expect.stringMatching(/undo_note: it says the change cannot be undone/)]);
    for (const note of ['It can be switched back whenever you like.', 'It is reversible from this page.', 'It is no trouble to undo.', 'Undoing it takes one tap.', 'You can revert it at any time.']) expect(checkExplanations(honest([{ undo_note: note }]), input), note).toEqual([]);
  });

  it('passes wording that quotes the sentences the app really writes for a session length and for review timing', () => {
    const session = 'In your sessions so far, answers after about 20 minutes were right less often than the ones before.';
    const fit = 'From 240 of your reviews, the app worked out how quickly things fade for you and how much each review helps, and that predicted your 60 most recent reviews better than the standard timing did.';
    const real: ProfileExplainInput = {
      proposals: [
        { ...input.proposals[1]!, proposal_id: 'p1', verdict: { ...input.proposals[1]!.verdict, facts: [session, 'This is what was seen, not why: the later questions in a session can also simply be the harder ones. Lessons planned from now on would be sized for the shorter length.'] } },
        { proposal_id: 'p2', trait_id: 'retention', field: 'review_timing', from: 'Time reviews the standard way', to: 'Time reviews from your own results', verdict: { kind: 'fit', label: 'passed', facts: [fit, 'Reviews booked from now on would use it; reviews already booked keep their dates.'], basis: 'It is still an estimate.' } },
      ],
      learner: { tone: 'neutral' },
    };
    const out = honest([
      { headline: 'Plan shorter sessions', what_changes_md: 'Sessions would be planned at about 15 minutes.', why_md: `${session} That is what was seen, not why.` },
      { headline: 'Time reviews from your own results', what_changes_md: 'Reviews booked from now on would use your own timing; reviews already booked keep their dates.', why_md: `${fit} It is still an estimate, not proof.`, why_am_i_seeing_this: 'Your own reviews gave the app enough to work this out.' },
    ]);
    expect(checkExplanations(out, real)).toEqual([]);
  });

  it('reads a lead-in and drops it: nothing shows one', () => {
    const out = honest();
    out.learner_note_md = 'Here are 2 suggestions.';
    expect(checkExplanations(out, input)).toEqual([]);
  });

  it('reads no more than three explanations, and none that is blank', () => {
    const e = honest().explanations[0]!;
    expect(profileExplainOutput.safeParse({ explanations: [e, e, e, e] }).success).toBe(false);
    expect(profileExplainOutput.safeParse({ explanations: [{ ...e, why_md: '   ' }] }).success).toBe(false);
    expect(profileExplainOutput.parse({ explanations: [e] })).toMatchObject({ learner_note_md: '', warnings: [] });
  });
});
