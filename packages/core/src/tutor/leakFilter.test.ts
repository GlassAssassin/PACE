import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { findLeak, LeakFilter, textLeaks, type FilterEvent, type LeakRules } from './leakFilter';

const emptyRules: LeakRules = { keys: [], optionIds: [], visible: [] };
const rules = (keys: string[] = [], optionIds: string[] = [], visible: string[] = []): LeakRules => ({ keys, optionIds, visible });
const shown = (events: FilterEvent[]): string => events.map((event) => event.type === 'text' ? event.text : '').join('');
const original = (events: FilterEvent[]): string => events.map((event) => event.type === 'text' ? event.text : event.chunk).join('');

function feed(parts: string[], protectedRules: LeakRules | null = emptyRules): FilterEvent[] {
  const filter = new LeakFilter(protectedRules);
  return [...parts.flatMap((part) => filter.push(part)), ...filter.flush()];
}

function split(text: string, sizes: number[]): string[] {
  const parts: string[] = [];
  let offset = 0;
  for (const size of sizes) {
    parts.push(text.slice(offset, offset + size));
    offset += size;
  }
  parts.push(text.slice(offset));
  return parts;
}

describe('findLeak', () => {
  it('matches long keys and phrases after the required normalization', () => {
    expect(findLeak('Use mitochondria here.', rules(['mitochondria']))).toBe('exact_key');
    expect(findLeak('Try **THE** _Power_ `House`.', rules(['the power house']))).toBe('exact_key');
    expect(findLeak('Try CAFÉ.', rules(['café']))).toBe('exact_key');
    expect(findLeak('Try cafe\u0301.', rules(['café']))).toBe('exact_key');
    expect(findLeak('Try ＣＡＦÉ.', rules(['café']))).toBe('exact_key');
    expect(findLeak('Say “l’esprit” here.', rules(['"l\'esprit"']))).toBe('exact_key');
    expect(findLeak('Use the\t\n power   house.', rules(['the power house']))).toBe('exact_key');
  });

  it.each(['observer', 'series', 'éser', 'seré', '2ser', 'ser2'])('respects Unicode word boundaries in %s', (word) => {
    expect(findLeak(`It is ${word}.`, rules(['ser']))).toBeNull();
  });

  it('matches short text only with telling context', () => {
    expect(findLeak('Use **ser** here.', rules(['ser']))).toBeNull();
    expect(findLeak('The verb is **ser**.', rules(['ser']))).toBe('exact_key');
    expect(findLeak('Here is an x.', rules(['x']))).toBeNull();
    expect(findLeak('The symbol is x.', rules(['x']))).toBe('exact_key');
  });

  it.each(['£30', 'Â£30', '30%', '30.', '30.00', '+30', '€ 30', '３０'])('matches the numeric value in %s', (number) => {
    expect(findLeak(`It equals ${number}`, rules(['30']))).toBe('exact_key');
  });

  it.each(['300', '130', '3.0', '30.5', '0.30', '-30', '130,000'])('does not match 30 within %s', (number) => {
    expect(findLeak(`It equals ${number}`, rules(['30']))).toBeNull();
  });

  it.each(['40', '14', '4.5', '0.4', '.4'])('does not match 4 within %s', (number) => {
    expect(findLeak(`You get ${number}.`, rules(['4']))).toBeNull();
  });

  it.each(['£30', 'Â£30', '30%', '30 km', '30.0', '+30'])('recognizes a decorated numeric key %s', (key) => {
    expect(findLeak('The result is 30.', rules([key]))).toBe('exact_key');
  });

  it('matches grouped and large numbers without losing precision', () => {
    expect(findLeak('There were 1,200.', rules(['1200']))).toBe('exact_key');
    expect(findLeak('There were 1200.', rules(['1,200']))).toBe('exact_key');
    expect(findLeak('9007199254740992', rules(['9007199254740993']))).toBeNull();
    expect(findLeak('9007199254740993', rules(['9007199254740993']))).toBe('exact_key');
    expect(findLeak('It is -0.00.', rules(['0']))).toBe('exact_key');
    expect(findLeak('It is -4.50.', rules(['-4.5']))).toBe('exact_key');
  });

  it.each(['There are 4 steps.', 'There is 4 in the diagram.', 'There will be 4 parts.', 'Count 4 dots.', 'Use the 4 rules you know.'])('allows incidental short keys in %s', (text) => {
    expect(findLeak(text, rules(['4']))).toBeNull();
  });

  it.each([
    'So you get 4.', '= 4', 'It is 4.', 'The values are 4.', 'It equals 4.', 'This gives 4.',
    'This makes 4.', 'It comes to 4.', 'It works out to 4.', 'You get: 4.', 'You get to 4.',
    '25% of 16 = 4', 'The answer is 4.', 'The answer is below: count 4 dots.',
  ])('blocks a short key with telling context in %s', (text) => {
    expect(findLeak(text, rules(['4']))).toBe('exact_key');
  });

  it.each(['4', '4.', '**4**', '4 km.', 'Probably 4.', '£4', '4%'])('blocks a reply that is little more than the short key: %s', (text) => {
    expect(findLeak(text, rules(['4']))).toBe('exact_key');
  });

  it.each(["It's 4.", "That's 4.", 'It would be 4.', 'Say 4.', 'Write 4 in the box.', 'Enter 4.', 'Type 4.'])('blocks a short key handed over in %s', (text) => {
    expect(findLeak(text, rules(['4']))).toBe('exact_key');
  });

  it('reads a key that opens a chunk with the end of the chunk before it', () => {
    expect(findLeak('4 apples in the whole basket.', rules(['4']))).toBeNull();
    expect(findLeak('4 apples in the whole basket.', rules(['4']), 'It comes to\n')).toBe('exact_key');
    expect(findLeak('**4** apples in the whole basket.', rules(['4']), 'So the total is:\n')).toBe('exact_key');
    expect(findLeak('4 apples in the whole basket.', rules(['4']), 'Think about the basket.\n')).toBeNull();
    // Words inside the chunk come first: the chunk before only matters when the key opens it.
    expect(findLeak('Count 4 dots.', rules(['4']), 'It equals\n')).toBeNull();
  });

  it('lets a key the question shows be mentioned and repeated, but not given as the answer', () => {
    const question = rules(['7'], [], ['What is 7 × 1?']);
    expect(findLeak('The question asks what 7 × 1 comes out as.', question)).toBeNull();
    expect(findLeak('What is 7 × 1?', question)).toBeNull();
    expect(findLeak('It equals 7.', question)).toBe('exact_key');
    expect(findLeak('It is 7.', question)).toBe('exact_key');
    expect(findLeak('Why 7?', question)).toBeNull();
    expect(findLeak('7?', question)).toBeNull();
    expect(findLeak('Why 7?', rules(['7'], [], ['How many days are in a week?']))).toBe('exact_key');
    expect(findLeak('7.', question)).toBe('exact_key');
    expect(findLeak('The answer is 7.', question)).toBe('exact_key');
    const given = rules(['7'], [], ['The width is 7 cm and the area is 49. How long is the other side?']);
    expect(findLeak('The width is 7 cm.', given)).toBeNull();
    expect(findLeak('You are told the width, 7 cm, and the area.', given)).toBeNull();
    expect(findLeak('The other side is 7.', given)).toBe('exact_key');
    expect(findLeak('Think about what mitochondria do.', rules(['mitochondria'], [], ['What do MITOCHONDRIA do?']))).toBeNull();
    expect(findLeak('Mitochondria.', rules(['mitochondria'], [], ['What do MITOCHONDRIA do?']))).toBe('exact_key');
    expect(findLeak('The result is 1200.', rules(['1,200'], [], ['The question mentions £1,200.']))).toBe('exact_key');
    expect(findLeak('It mentions £1,200 at the start.', rules(['1,200'], [], ['The question mentions £1,200.']))).toBeNull();
  });

  it('ignores empty keys, and matches visible text with the same boundaries and values', () => {
    expect(findLeak('Anything.', rules(['', ' **_` ']))).toBeNull();
    expect(findLeak('There are 4 steps.', rules(['4'], [], ['There are 4 steps.']))).toBeNull();
    expect(findLeak('It is ser.', rules(['ser'], [], ['Observe an observer.']))).toBe('exact_key');
    expect(findLeak('It is 4.', rules(['4'], [], ['Choose between 14 and 40.']))).toBe('exact_key');
    expect(findLeak('Option b.', rules([], ['b'], ['Option b is visible.']))).toBe('option_letter');
  });

  it.each([
    'The answer is', "The answer's", 'The answer would be', 'The correct answer', 'The right answer',
    'The solution is', 'Correct answer:', 'Answer:', 'A full answer would', 'A complete answer would',
    'You should answer', 'You should write', 'You should say', 'The key is', 'Here is the answer', "Here's the answer",
  ])('blocks the answer announcement %s', (phrase) => {
    expect(findLeak(`${phrase} something.`, emptyRules)).toBe('answer_phrase');
  });

  it.each([
    'What do you think the answer is?', 'Is the answer bigger or smaller than 10?',
    'What do you think the answer is?”  ', 'What do you think the answer is?»',
    'Your answer.', 'An answer.', 'Any answer.',
    "I can't give you the answer.", "I don't know is a fine answer.",
    'Your answer: try again.', 'An answer: your own words.', 'Any answer: give it a try.',
    'The answer island has a name.', 'Your answers: try again.',
  ])('allows safe answer discussion in %s', (text) => {
    expect(findLeak(text, emptyRules)).toBeNull();
  });

  it('does not suppress an exact key just because it occurs in a question', () => {
    expect(findLeak('Could it be mitochondria?', rules(['mitochondria']))).toBe('exact_key');
    expect(findLeak('Is the result 4?', rules(['4']))).toBeNull();
    expect(findLeak('Is 4 correct?', rules(['4']))).toBe('exact_key');
  });

  it.each([
    'Option b.', 'Choice B.', 'Answer b.', '(b)', 'b) Do this.', 'Try b) here.', "It's b.",
    'Pick b.', 'Choose b.', 'Select b.', 'Go with b.', 'b is correct.', 'B is right.', 'It’s **Ｂ**.',
  ])('blocks correct option references in %s', (text) => {
    expect(findLeak(text, rules([], ['b']))).toBe('option_letter');
  });

  it.each([
    'Option c.', 'Choice a.', '(d)', 'a) First.', "It's c.", 'Pick a.', 'Choose c.', 'Select d.',
    'Go with a.', 'c is correct.', 'a is right.', 'Option beta.', 'Pick bé.', 'éb is correct.',
    'xb) is a symbol.', 'Option b?', 'Would you pick b?”', 'Would you pick b?』',
  ])('allows other IDs, larger tokens and questions in %s', (text) => {
    expect(findLeak(text, rules([], ['b']))).toBeNull();
  });

  it('escapes punctuation in keys and option IDs', () => {
    expect(findLeak('Use a+b(c).', rules(['a+b(c)']))).toBe('exact_key');
    expect(findLeak('Pick b+.', rules([], ['b+']))).toBe('option_letter');
    expect(findLeak('Pick bb.', rules([], ['b+']))).toBeNull();
    expect(findLeak('Answer b.', rules([], ['']))).toBeNull();
  });

  it('reports exact keys before options, and options before answer phrases', () => {
    expect(findLeak('The answer is mitochondria, option b.', rules(['mitochondria'], ['b']))).toBe('exact_key');
    expect(findLeak('The correct answer: option b.', rules([], ['b']))).toBe('option_letter');
    expect(findLeak('The answer is over there.', rules(['4'], ['b']))).toBe('answer_phrase');
  });

  it.each(['B.', 'b', '**B**', 'Definitely B.', 'I think B.'])('blocks a reply that is little more than the correct letter: %s', (text) => {
    expect(findLeak(text, rules([], ['b']))).toBe('option_letter');
  });

  it.each(['A good question.', 'C.', 'B?', 'Read the options again and compare them.', 'Plan your answer before you pick.'])('allows %s when b is correct', (text) => {
    expect(findLeak(text, rules([], ['b']))).toBeNull();
  });

  describe('withheld explanations', () => {
    const claim = 'To add fractions with the same denominator, add the numerators and keep the denominator.';
    const withheld = (visible: string[] = ['What do you think 1/4 + 2/4 comes to?']): LeakRules => ({ keys: [], optionIds: [], visible, ideas: [claim, 'A percentage is a number out of every hundred.\nSo 40% means 40 out of 100.'] });

    it.each([
      'Add the numerators and keep the denominator.',
      'You just add the two numerators, and the denominator stays: keep it.',
      'Did you remember to add the numerators and keep the denominator?',
      'A percentage is just a number out of every hundred.',
    ])('blocks a sentence that says what a withheld explanation says: %s', (text) => {
      expect(findLeak(text, withheld())).toBe('idea');
    });

    it.each([
      'The question asks what you think the two fractions add up to.',
      'Have a guess: a wrong guess is still useful.',
      'Look at the two denominators. What do you notice?',
      'Take your time.',
      '"I don\'t know" is a fine answer, and help comes right after you answer.',
    ])('allows clarifying and encouraging: %s', (text) => {
      expect(findLeak(text, withheld())).toBeNull();
    });

    it('does not count words the question itself uses, and needs enough distinctive words to judge', () => {
      const shown = withheld(['Add the numerators and keep the denominator: true or false for fractions with the same denominator?']);
      expect(findLeak('Add the numerators and keep the denominator.', shown)).toBeNull();
      expect(findLeak('Ser is identity.', { keys: [], optionIds: [], visible: [], ideas: ['Ser is for identity.'] })).toBeNull();
      expect(findLeak('Anything at all.', { keys: [], optionIds: [], visible: [], ideas: [] })).toBeNull();
    });
  });
});

describe('textLeaks', () => {
  it('checks a longer text a sentence at a time', () => {
    expect(textLeaks('Learner asked for the answer. Seems tired.', rules(['84']))).toBe(false);
    expect(textLeaks('Learner is stuck. The answer is 84. Seems tired.', rules(['84']))).toBe(true);
    expect(textLeaks('{"observation":"confused","detail":"It equals 84."}', rules(['84']))).toBe(true);
    expect(textLeaks('', rules(['84']))).toBe(false);
  });
});

describe('LeakFilter', () => {
  it('passes null rules through immediately, including text that would leak', () => {
    const filter = new LeakFilter(null);
    expect(filter.push('The answer is')).toEqual([{ type: 'text', text: 'The answer is' }]);
    expect(filter.push(' 4')).toEqual([{ type: 'text', text: ' 4' }]);
    expect(filter.push('')).toEqual([]);
    expect(filter.flush()).toEqual([]);
    expect(filter.flush()).toEqual([]);
  });

  it('emits nothing for empty input with rules', () => {
    const filter = new LeakFilter(emptyRules);
    expect(filter.push('')).toEqual([]);
    expect(filter.flush()).toEqual([]);
  });

  it('holds sentences across three-character pushes and rejoins exactly', () => {
    const reply = 'Think it through. Try a smaller case! Then check?';
    const boundaries = [reply.indexOf('. ') + 2, reply.indexOf('! ') + 2];
    const filter = new LeakFilter(emptyRules);
    const events: FilterEvent[] = [];
    for (let offset = 0; offset < reply.length; offset += 3) {
      events.push(...filter.push(reply.slice(offset, offset + 3)));
      const fed = Math.min(offset + 3, reply.length);
      const end = boundaries.filter((boundary) => boundary <= fed).at(-1) ?? 0;
      expect(shown(events)).toBe(reply.slice(0, end));
    }
    events.push(...filter.flush());
    expect(shown(events)).toBe(reply);
  });

  it('holds a decimal point and an abbreviation dot, and releases on a line break', () => {
    const filter = new LeakFilter(emptyRules);
    expect(filter.push('Start at 3.')).toEqual([]);
    expect(filter.push('5 and use e.g.that example')).toEqual([]);
    expect(filter.push('\nNext')).toEqual([{ type: 'text', text: 'Start at 3.5 and use e.g.that example\n' }]);
    expect(filter.flush()).toEqual([{ type: 'text', text: 'Next' }]);
  });

  it.each(['\n', '\r\n', '\r', '\u2028', '\u2029'])('includes the line break %j in its chunk', (newline) => {
    const filter = new LeakFilter(emptyRules);
    expect(filter.push(`Think${newline}Wait`)).toEqual([{ type: 'text', text: `Think${newline}` }]);
    expect(filter.flush()).toEqual([{ type: 'text', text: 'Wait' }]);
  });

  it('waits for closing quotes, brackets and following whitespace', () => {
    const filter = new LeakFilter(emptyRules);
    expect(filter.push('Try this.')).toEqual([]);
    expect(filter.push('”)]')).toEqual([]);
    expect(filter.push(' \tNext')).toEqual([{ type: 'text', text: 'Try this.”)] \t' }]);
    expect(filter.flush()).toEqual([{ type: 'text', text: 'Next' }]);
  });

  it('recognizes Unicode closing quotes and brackets at sentence ends', () => {
    expect(feed(['Think carefully!』】 Next'])).toEqual([
      { type: 'text', text: 'Think carefully!』】 ' },
      { type: 'text', text: 'Next' },
    ]);
  });

  it('releases an unpunctuated thousand-character run in pieces of at most 400', () => {
    const text = 'x'.repeat(1000);
    const events = feed([text]);
    expect(events.map((event) => event.type === 'text' ? event.text.length : -1)).toEqual([400, 400, 200]);
    expect(shown(events)).toBe(text);
  });

  it('uses the last whitespace within the first 400 characters when capped', () => {
    const filter = new LeakFilter(emptyRules);
    const first = `${'x'.repeat(200)} ${'y'.repeat(150)}\t`;
    expect(filter.push(first + 'z'.repeat(100))).toEqual([{ type: 'text', text: first }]);
    expect(filter.flush()).toEqual([{ type: 'text', text: 'z'.repeat(100) }]);
    expect(new LeakFilter(emptyRules).push('x'.repeat(400))).toEqual([]);
  });

  it('reports the reason and original blocked text, preserving the surrounding chunks', () => {
    const events = feed(['Think first. The **answer** is 4. Try again. '], rules(['4']));
    expect(events).toEqual([
      { type: 'text', text: 'Think first. ' },
      { type: 'blocked', reason: 'exact_key', chunk: 'The **answer** is 4. ' },
      { type: 'text', text: 'Try again. ' },
    ]);
    expect(shown(events)).toBe('Think first. Try again. ');
    expect(feed(['Pick b. Answer: four. '], rules([], ['b']))).toEqual([
      { type: 'blocked', reason: 'option_letter', chunk: 'Pick b. ' },
      { type: 'blocked', reason: 'answer_phrase', chunk: 'Answer: four. ' },
    ]);
  });

  it('checks the unterminated remainder on flush and supports reuse', () => {
    const filter = new LeakFilter(rules(['4']));
    expect(filter.push('So you get 4')).toEqual([]);
    expect(filter.flush()).toEqual([{ type: 'blocked', reason: 'exact_key', chunk: 'So you get 4' }]);
    expect(filter.flush()).toEqual([]);
    expect(filter.push('Think again. ')).toEqual([{ type: 'text', text: 'Think again. ' }]);
    expect(filter.flush()).toEqual([]);
  });

  it('catches an answer split from its lead-in by a line break or a blank line', () => {
    expect(shown(feed(['It comes to\n84 apples in the whole basket.'], rules(['84'])))).toBe('It comes to\n');
    expect(shown(feed(['It comes to:\n\n', '84 apples in the whole basket.'], rules(['84'])))).toBe('It comes to:\n\n');
    expect(shown(feed(['The correct one is\n', 'B.'], rules([], ['b'])))).toBe('The correct one is\n');
    expect(shown(feed(['Hmm. ', '84.'], rules(['84'])))).toBe('Hmm. ');
  });

  it('keeps individually safe questions separate from following statements', () => {
    const events = feed(['What do you think the answer is? Think again. ']);
    expect(events).toHaveLength(2);
    expect(events.every((event) => event.type === 'text' && findLeak(event.text, emptyRules) === null)).toBe(true);
  });

  it('preserves safe input for arbitrary stream splits', () => {
    const safeText = fc.array(fc.constantFrom('a', 'é', '字', ' ', '\t', '\r', '\n', '.', '!', '?', '"', ')', '*', '_', '`', '3', '5', '\u00a0', '😀'), { maxLength: 1200 }).map((chars) => chars.join(''));
    fc.assert(fc.property(safeText, fc.array(fc.integer({ min: 0, max: 70 }), { maxLength: 60 }), (text, sizes) => {
      const events = feed(split(text, sizes));
      expect(shown(events)).toBe(text);
      expect(events.every((event) => event.type === 'text')).toBe(true);
    }), { numRuns: 150 });
  });

  it('never emits a text event that the detector would block', () => {
    const protectedRules = rules(['mitochondria', '4', 'ser'], ['b']);
    const fragment = fc.constantFrom(
      'Think first. ', 'The answer is 4. ', 'Option b. ', 'Mitochondria!\n', 'It is ser. ',
      'What do you think the answer is? ', 'Is option b right? ', 'There are 4 steps. ',
      'You should write ', 'something', 'x'.repeat(450), '\n',
    );
    fc.assert(fc.property(fc.array(fragment, { maxLength: 25 }), fc.array(fc.integer({ min: 0, max: 50 }), { maxLength: 70 }), (fragments, sizes) => {
      const text = fragments.join('');
      const events = feed(split(text, sizes), protectedRules);
      expect(original(events)).toBe(text);
      let before = '';
      for (const event of events) {
        if (event.type === 'text') expect(findLeak(event.text, protectedRules, before)).toBeNull();
        else expect(findLeak(event.chunk, protectedRules, before)).toBe(event.reason);
        const chunk = event.type === 'text' ? event.text : event.chunk;
        if (chunk.trim()) before = chunk;
      }
    }), { numRuns: 150 });
  });
});
