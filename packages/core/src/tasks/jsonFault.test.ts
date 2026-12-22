// What a repair is told when a reply came back as text and not as an object.
import { describe, expect, it } from 'vitest';
import { jsonFault, structureAt } from './jsonFault';

describe('why a text reply could not be read', () => {
  it('says there is no object when there is none', () => {
    expect(jsonFault('I could not do that.')).toMatch(/holds no JSON object/);
    expect(jsonFault('')).toMatch(/holds no JSON object/);
  });

  it('says what the parser said and shows the place, for JSON with a slip in it', () => {
    // A backslash that starts no JSON escape, as code in a string often has.
    const reply = String.raw`{"title": "Paths", "brief_md": "Print C:\data and stop.", "points": 3}`;
    const said = jsonFault(reply);
    expect(said).toMatch(/^The reply is not valid JSON \(/);
    expect(said).toContain('Near: ');
    expect(said).toContain('Print C:');
    expect(said).toMatch(/every backslash must be written as two/);
  });

  it('gives the advice that fits what went wrong', () => {
    // A quote inside a string that was not escaped, as an SVG attribute often is.
    expect(jsonFault('{"svg": "<rect x="20" />", "n": 1}')).toMatch(/a double quote inside a string was not escaped/);
    // A bracket closed too early leaves text after the object.
    expect(jsonFault('{"a": [1, 2]}, "b": 3}')).toMatch(/a closing bracket too many, or text after the object/);
  });

  it('says where the reader stood, so that a brace left out earlier can be found', () => {
    // The slip a real lesson made three times: `worked_example` is never closed, so the two keys after it are filed
    // under it, `est_minutes` is filed under `ladder`, and the reader only stops at the next segment.
    const reply = '{"segments":[{"id":"s1"},{"id":"s3","ladder":{"start":"L1","worked_example":{"stem_md":"x","steps":[{"id":"w1"}],"final_answer_md":"y",'
      + '"principle_step_id":"w2","fallback_instances":[]},"est_minutes":7},{"id":"s4"}]}';
    const said = jsonFault(reply);
    expect(said).toContain('`segments[1]` is still open');
    expect(said).toContain('`segments[1].ladder.worked_example` (keys: stem_md, steps, final_answer_md, principle_step_id, fallback_instances)');
    expect(said).toContain('`segments[1].ladder` (keys: start, worked_example, est_minutes)');
    expect(said).toContain('a closing brace is missing just before it');
    expect(said.length).toBeLessThan(1100);
    // Braces and quotes inside a string are text, not structure.
    expect(structureAt('{"a":"x } \\" { y","b":[1,{"c":2', 30)).toContain('`b[1]` is still open');
  });

  it('is short however long the reply is', () => {
    const long = `{"a": "${'x'.repeat(50_000)}", "b": tru}`;
    expect(jsonFault(long).length).toBeLessThan(700);
  });

  it('says so when the object is fine and something else was the matter', () => {
    expect(jsonFault('{"a": 1}')).toMatch(/reply with the JSON object alone/);
  });
});
