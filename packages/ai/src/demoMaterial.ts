// Demo mode for a course taught from the learner's own material (Phase 6, part 6c). The sample course is the
// same whatever the subject, so the sample can only show the mechanics: a course that says which units rest on
// the material, lessons whose explanations point to the passage they were given, and a note where the material
// and the engine disagree. Every other Demo course (one with no material) is untouched by this file.

/**
 * A small sample text to add as material in Demo mode and in tests: a page of notes with headings. One line of
 * it is wrong on purpose ("out of a thousand"), so the note about a disagreement has something to show.
 */
export const DEMO_NOTES_MD = `# Notes on percentages

## What a percentage is

A percentage is a way of writing a part of a whole. My course writes it as a part out of a thousand, with the sign % after the number.
Half of something is 50%. All of it is 100%.

## Finding a percentage of a number

To find a percentage of a number, turn the percentage into a decimal and multiply.
For 15% of 80: 15% is 0.15, and 0.15 times 80 is 12.
A quick check: 10% of 80 is 8, and 5% is half of that, 4. Together that is 12.

## Percentage change

A percentage change compares the difference with the starting value, never with the end value.
From 80 to 100 the difference is 20, and 20 out of 80 is 25%, so that is a rise of 25%.
`;

const MODEL_KNOWLEDGE = 'model_knowledge';
const disputed = (text: unknown): boolean => /out of a thousand/i.test(String(text ?? ''));

interface DemoGrounding {
  materials?: { id: string; title: string }[];
  passages?: { source_id: string; material_id: string; where: string; text: string }[];
}

/** The sample outline, as planned from material: every unit says what it rests on, and one was added. */
export function demoOutlineFromMaterial(outline: any, grounding: DemoGrounding): unknown {
  const wrong = (grounding.passages ?? []).find((p) => disputed(p.text));
  const material = (grounding.materials ?? []).find((m) => m.id === wrong?.material_id);
  return {
    ...outline,
    levels: outline.levels.map((l: any) => ({ ...l, units: l.units.map((u: any) => ({ ...u, basis: u.type === 'project' ? 'general_knowledge' : 'material' })) })),
    personalization_notes: ['Demo mode: planned from your material. With the real AI engine the units follow what it covers.', ...outline.personalization_notes],
    warnings: [
      ...outline.warnings,
      ...(wrong ? [`Your material "${material?.title ?? ''}" (${wrong.where}) says a percentage is a part out of a thousand. It is usually a part out of a hundred. Lessons teach what your material says and show you that the two differ.`] : []),
    ],
  };
}

/**
 * The sample level, as planned from material: each concept names the passage it was written from, one each in the
 * order they come, and a concept beyond the last passage is marked as general knowledge.
 */
export function demoLevelFromMaterial(level: any, grounding: DemoGrounding): unknown {
  const passages = grounding.passages ?? [];
  return { ...level, nodes: level.nodes.map((n: any, i: number) => ({ ...n, sources: [passages[i]?.source_id ?? MODEL_KNOWLEDGE] })) };
}

/**
 * The sample lesson, as written from material: each concept's explanations point to the passage the course plan
 * named for it, when the lesson was given that passage. A concept with none is marked as general knowledge. A
 * passage with the sample's deliberate mistake in it brings a note.
 */
export function demoLessonFromMaterial(lesson: any, input: { grounding: DemoGrounding; nodes?: { id: string; sources?: string[] }[] }): unknown {
  const passages = input.grounding.passages ?? [];
  const named = (nodeId: string): string[] => (input.nodes ?? []).find((n) => n.id === nodeId)?.sources ?? [];
  return {
    ...lesson,
    segments: lesson.segments.map((s: any) => {
      if (s.kind !== 'resolve') return s;
      const passage = passages.find((p) => named(s.node_id).includes(p.source_id));
      if (!passage) return { ...s, sources: [MODEL_KNOWLEDGE] };
      return {
        ...s,
        sources: [passage.source_id],
        ...(disputed(passage.text)
          ? { source_note_md: 'Your material says a percentage is a part out of a thousand. The usual meaning is a part out of a hundred (a part out of a thousand is called per mille). This lesson follows your material. Check which one your course uses.' }
          : {}),
      };
    }),
  };
}
