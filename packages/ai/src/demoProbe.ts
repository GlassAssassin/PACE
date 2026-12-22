// Demo mode's "Need more information" check (`profile.probe`): two short practice problems on the two concepts
// the app chose, each followed by a question from memory. It follows the design it is given and nothing else.
// In the two designs with an explanation it also writes a short recap of each concept: two parts the app orders
// (`sequencing_pair`), or words for one concept and a picture for the other (`format_pair`). There the practice
// problems are asked first, once each, with no hints, and their working is shown at the end.

const HINTS = [
  { rung: 'H1', text_md: 'Read each statement slowly, one at a time.' },
  { rung: 'H2', text_md: 'Rule out the one that mixes up cause and effect.' },
  { rung: 'H3', text_md: 'Two are left. Which of them says what you learned, and not its opposite?' },
  { rung: 'H4', text_md: 'It is the statement listed first.' },
];

/** The recap of one concept, in the shape its design asks for. */
function demoTeach(kind: string, condition: string, title: string): unknown {
  if (kind === 'sequencing_pair') {
    return {
      rule_md: `Demo mode, the rule: "${title}" is one idea, and it holds for one reason. Keep the idea and its reason together and you can rebuild the rest.`,
      example_md: `Demo mode, an example: take one everyday case of "${title}". Say what happens in it first, then say why it happens. The why is the part that carries over to a case you have not met.`,
    };
  }
  if (condition === 'visual') {
    return {
      content_md: `Demo mode: "${title}" as a picture. Follow the arrows from left to right.`,
      assets: [
        {
          kind: 'mermaid',
          content: 'graph LR; A[A case you meet] --> B[The idea] --> C[Why it holds]',
          alt_text: 'Three boxes in a row: a case you meet leads to the idea, which leads to why it holds.',
          language: null,
        },
      ],
    };
  }
  return {
    content_md: `Demo mode: "${title}" in words. Start from a case you meet, name the idea that is at work in it, and then say why the idea holds. The case leads to the idea, and the idea leads to its reason.`,
  };
}

const INTRO: Record<string, string> = {
  feedback_pair: 'Need more information: two quick practice problems on ideas you have already learned, about a minute each. They count as practice too.',
  sequencing_pair: 'Need more information: two practice problems on ideas you have already learned, then a short recap and one question from memory for each. It counts as practice too.',
  format_pair: 'Need more information: two practice problems on ideas you have already learned, then a short recap and one question from memory for each. It counts as practice too.',
};

export function demoProbe(input: any): unknown {
  const arms: any[] = input?.design?.arms ?? [];
  const kind: string = input?.design?.kind ?? 'feedback_pair';
  const taught = kind !== 'feedback_pair';
  const title = (nodeId: string): string => (input?.nodes ?? []).find((n: any) => n.id === nodeId)?.title ?? nodeId;
  const shared = (nodeId: string) => ({ node_id: nodeId, difficulty: 3, assets: [], accept: [], distractor_feedback: [], misconception_tags: [], solicit_explanation: false, sources: [], est_minutes: 0.5 });
  return {
    learner_intro_md: INTRO[kind] ?? INTRO.feedback_pair,
    segments: arms.map((arm, i) => ({
      arm_id: arm.arm_id,
      node_id: arm.node_id,
      condition: arm.condition,
      exercise_ids: [`p${i + 1}`, `c${i + 1}`],
      est_seconds: taught ? 90 : 80,
      ...(taught ? { teach: demoTeach(kind, arm.condition, title(arm.node_id)) } : {}),
    })),
    exercises: arms.flatMap((arm, i) => [
      {
        ...shared(arm.node_id),
        id: `p${i + 1}`,
        type: 'mcq',
        prompt_md: `Demo mode: which statement about "${title(arm.node_id)}" is right?`,
        options: [
          { id: 'a', text_md: 'The first statement' },
          { id: 'b', text_md: 'The second statement' },
          { id: 'c', text_md: 'The third statement' },
        ],
        answer: { option_ids: ['a'] },
        rubric: [],
        // With a recap to follow, the problem is answered once, with no hints, and its working is shown at the end.
        hints: taught ? [] : HINTS,
        explanation_md: 'Worked through: the second statement swaps cause and effect, so it is out. The third says the opposite of the idea, so it is out too. That leaves the first, which says the idea as it was taught.',
        distractor_feedback: [{ option_id: 'b', feedback_md: 'That mixes up cause and effect.', misconception_tag: 'cause_effect_swap' }],
      },
      {
        ...shared(arm.node_id),
        id: `c${i + 1}`,
        type: 'free_recall',
        prompt_md: taught
          ? `From memory: pick a case of "${title(arm.node_id)}" that the recap did not use. Say what happens in it and why.`
          : `From memory: in a sentence or two, say what "${title(arm.node_id)}" means and why it holds.`,
        answer: { model_answer_md: 'A complete answer states the idea and the reason it holds.' },
        rubric: [
          { id: 'c1', criterion: 'States the central idea correctly', points: 2, core: true },
          { id: 'c2', criterion: 'Gives the reason it holds', points: 1, core: false },
        ],
        hints: [],
        explanation_md: 'The idea, and the reason it holds, in one or two sentences.',
      },
    ]),
    uncertain_items: [],
    warnings: [],
  };
}
