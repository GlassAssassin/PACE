import { describe, expect, it } from 'vitest';
import { AdapterError, type ChatEvent, type ChatSession } from '../provider';
import { BLOCKED_REPLY, runTutorTurn, WITHHELD_ARGS, type ToolOutcome, type TurnRecord, type TutorEvent } from './engine';
import type { LeakRules } from './leakFilter';
import { checkToolCall, runCheck, type Assistance, type TutorToolCall } from './tools';

/** A scripted conversation: each call to `send` plays the next reply, a few characters at a time. */
function scripted(replies: (string | AdapterError)[]): ChatSession & { sent: string[] } {
  const sent: string[] = [];
  return {
    sent,
    async *send(text: string): AsyncIterable<ChatEvent> {
      sent.push(text);
      const reply = replies.shift() ?? 'Nothing more to say.';
      if (reply instanceof AdapterError) {
        yield { type: 'text', text: 'Starting to answer' };
        yield { type: 'error', error: reply };
        return;
      }
      for (const piece of reply.match(/.{1,5}/gs) ?? []) yield { type: 'text', text: piece };
      yield { type: 'turn_end', usage: { inputTokens: 10, outputTokens: 5 }, model: 'test-model' };
    },
    close() {},
  };
}

const execute = (call: TutorToolCall): ToolOutcome => {
  if (call.name === 'run_check' && call.args.kind === 'math') {
    const r = runCheck(call.args);
    return r.ok ? { note: `Checked: ${call.args.expression} = ${r.value}`, result: { value: r.value } } : { note: '', result: { error: r.error } };
  }
  return { note: call.name === 'mark_told' ? 'Marked as told.' : '' };
};

async function turn(chat: ChatSession, opts: { assistance?: Assistance; rules?: LeakRules | null; message?: string; execute?: (call: TutorToolCall) => ToolOutcome } = {}): Promise<{ events: TutorEvent[]; record: TurnRecord; text: string }> {
  const run = runTutorTurn({ chat, message: opts.message ?? 'hello', assistance: opts.assistance ?? 'open', rules: opts.rules ?? null, execute: opts.execute ?? execute });
  const events: TutorEvent[] = [];
  let next = await run.next();
  while (!next.done) {
    events.push(next.value);
    next = await run.next();
  }
  return { events, record: next.value, text: events.filter((e) => e.type === 'text').map((e) => (e as { text: string }).text).join('') };
}

describe('runTutorTurn', () => {
  it('streams the reply as it arrives and records what was shown', async () => {
    const chat = scripted(['What have you tried so far? Tell me your first step.']);
    const { events, record, text } = await turn(chat, { message: 'help me' });
    expect(chat.sent).toEqual(['help me']);
    expect(text).toBe('What have you tried so far? Tell me your first step.');
    expect(events.at(-1)).toEqual({ type: 'done' });
    expect(events.filter((e) => e.type === 'text').length).toBeGreaterThan(1);
    expect(record).toMatchObject({ text, blocked: 0, ended: 'done', model: 'test-model', usage: { inputTokens: 10, outputTokens: 5 }, tools: [], toolErrors: [] });
  });

  it('takes a tool tag out of the reply, runs it, and sends the result back for the model to continue', async () => {
    const chat = scripted(['Let me check that instead of guessing.\n<tool name="run_check">{"kind":"math","expression":"12*7"}</tool>\n', 'It comes to 84.']);
    const { events, record, text } = await turn(chat);
    expect(text).toBe('Let me check that instead of guessing.\nIt comes to 84.');
    expect(text).not.toContain('<tool');
    expect(chat.sent[1]).toBe('<tool_result name="run_check">{"value":84}</tool_result>');
    expect(events.filter((e) => e.type === 'tool')).toEqual([{ type: 'tool', name: 'run_check', note: 'Checked: 12*7 = 84' }]);
    expect(record.tools).toEqual([{ name: 'run_check', args: { kind: 'math', expression: '12*7' }, ok: true, result: { value: 84 } }]);
    expect(record.usage).toEqual({ inputTokens: 20, outputTokens: 10 });
  });

  it('holds back a sentence that gives a protected answer away, and says so once', async () => {
    const rules: LeakRules = { keys: ['30'], optionIds: [], visible: ['What is 15% of 200?'] };
    const chat = scripted(['Good question. The answer is 30. It also equals 30 because of the rule. What was your first step?']);
    const { record, text } = await turn(chat, { assistance: 'after_grading', rules });
    expect(text).not.toContain('30');
    expect(text).toContain('Good question.');
    expect(text).toContain('What was your first step?');
    expect(text.split(BLOCKED_REPLY).length - 1).toBe(1);
    expect(record.blocked).toBe(2);
    expect(record.text).toBe(text);
  });

  it('shows the same reply untouched when nothing is protected', async () => {
    const chat = scripted(['The answer is 30, because 10% of 200 is 20 and 5% is 10.']);
    const { record, text } = await turn(chat, { rules: null });
    expect(text).toContain('The answer is 30');
    expect(record.blocked).toBe(0);
  });

  it('refuses tools that are unknown, malformed, or not allowed before an answer', async () => {
    const chat = scripted([
      [
        'One moment.',
        '<tool name="run_check">{"kind":"math","expression":"15*200/100"}</tool>',
        '<tool name="mark_told">{}</tool>',
        '<tool name="grant_mastery">{"node_id":"n1"}</tool>',
        '<tool name="open_sandbox">{"language":"python","code":"print(1)","instructions_md":"Run it."}</tool>',
        '<tool name="speak">{"text":"hola","language_code":"es"}</tool>',
        '<tool name="log_observation">{not json}</tool>',
        '<tool name="log_observation">{"observation":"confused","detail":"asked for the answer"}</tool>',
        'Have a go first.',
      ].join('\n'),
    ]);
    const { events, record, text } = await turn(chat, { assistance: 'after_grading', rules: { keys: [], optionIds: [], visible: [] } });
    // Nothing that could work the answer out, or reveal it, ran; the turn did not wait for a result.
    expect(chat.sent).toHaveLength(1);
    expect(events.filter((e) => e.type === 'tool')).toEqual([]);
    expect(record.tools.map((t) => [t.name, t.ok])).toEqual([['run_check', false], ['mark_told', false], ['grant_mastery', false], ['open_sandbox', false], ['speak', false], ['log_observation', false], ['log_observation', true]]);
    expect(record.toolErrors).toHaveLength(6);
    expect(record.toolErrors[0]).toMatch(/run_check.*until the learner has answered/);
    expect(record.toolErrors[2]).toMatch(/no tool called "grant_mastery"/);
    // Code to try and words to hear could each hand over what the step asks for.
    expect(record.toolErrors[3]).toMatch(/open_sandbox.*until the learner has answered/);
    expect(record.toolErrors[4]).toMatch(/speak.*until the learner has answered/);
    expect(text).toBe('One moment.\nHave a go first.');
  });

  it('ends the model\'s turn at a tool that returns a result: what it wrote after the tag is not shown', async () => {
    const chat = scripted([
      'Let me check.\n<tool name="run_check">{"kind":"math","expression":"12*7"}</tool>\nThat makes 94.\n<tool name="mark_told">{}</tool>',
      'It comes to 84.',
    ]);
    const { events, record, text } = await turn(chat);
    expect(text).toBe('Let me check.\nIt comes to 84.');
    expect(text).not.toContain('94');
    // The tool after the tag did not run either.
    expect(record.tools.map((t) => t.name)).toEqual(['run_check']);
    expect(events.filter((e) => e.type === 'tool')).toHaveLength(1);
    expect(record.toolErrors).toEqual([expect.stringMatching(/after a tool that returns a result was not shown/)]);
    expect(chat.sent).toHaveLength(2);
  });

  it('checks a tool\'s free text like the reply: a note that states the answer is not kept', async () => {
    const rules: LeakRules = { keys: ['84'], optionIds: [], visible: ['What is 12 × 7?'] };
    const ran: string[] = [];
    const chat = scripted([
      [
        'Have a go first.',
        '<tool name="log_observation">{"observation":"gave_up","detail":"The answer is 84."}</tool>',
        '<tool name="suggest_break">{"minutes":5,"reason":"It equals 84, so rest."}</tool>',
        '<tool name="grant_mastery">{"note":"it is 84"}</tool>',
        '<tool name="grant_mastery">{"The answer is 84.":true}</tool>',
        '<tool name="log_observation">{"detail": the answer is 84}</tool>',
        '<tool name="log_observation">{"observation":"gave_up","detail":"Asked to be told."}</tool>',
      ].join('\n'),
    ]);
    const { record } = await turn(chat, { assistance: 'after_grading', rules, execute: (call) => (ran.push(call.name), { note: '' }) });
    expect(ran).toEqual(['log_observation']);
    expect(record.tools.map((t) => [t.name, t.ok, t.args === WITHHELD_ARGS])).toEqual([
      ['log_observation', false, true],
      ['suggest_break', false, true],
      ['grant_mastery', false, true],
      ['grant_mastery', false, true],
      ['log_observation', false, true],
      ['log_observation', true, false],
    ]);
    // Nothing kept for the call log or the stored message repeats the answer.
    expect(JSON.stringify(record)).not.toContain('84');
    expect(record.toolErrors[0]).toMatch(/log_observation: its arguments stated something/);
  });

  it('leaves tool arguments alone when nothing is protected', async () => {
    const chat = scripted(['<tool name="log_observation">{"observation":"other","detail":"The answer is 84."}</tool>Noted.']);
    const { record } = await turn(chat, { rules: null });
    expect(record.tools).toEqual([{ name: 'log_observation', args: { observation: 'other', detail: 'The answer is 84.' }, ok: true, result: undefined }]);
  });

  it('keeps the reply and its record when a tool is refused late, breaks, or has an odd name', async () => {
    const chat = scripted(['Here goes.\n<tool name="mark_told">{}</tool>\n<tool name="suggest_break">{"minutes":5}</tool>\n<tool name="constructor">{}</tool>\nDone.']);
    const { events, record, text } = await turn(chat, {
      execute: (call) => {
        if (call.name === 'suggest_break') throw new Error('database is locked');
        return { note: '', refused: 'the learner has moved on from that item, so nothing was marked.' };
      },
    });
    expect(text).toBe('Here goes.\nDone.');
    expect(events.at(-1)).toEqual({ type: 'done' });
    expect(record.ended).toBe('done');
    expect(record.tools.map((t) => [t.name, t.ok])).toEqual([['mark_told', false], ['suggest_break', false], ['constructor', false]]);
    expect(record.toolErrors).toEqual([
      'mark_told: the learner has moved on from that item, so nothing was marked.',
      'suggest_break: the app could not carry that out.',
      'constructor: There is no tool called "constructor".',
    ]);
    expect(events.filter((e) => e.type === 'tool')).toEqual([]);
  });

  it('reports an engine error, keeps what was already shown, and marks the turn as failed', async () => {
    const limited = await turn(scripted([new AdapterError('rate_limited', 'Your plan limit was reached.', 1234)]));
    expect(limited.events.at(-1)).toEqual({ type: 'error', kind: 'rate_limited', message: 'Your plan limit was reached.', resetsAt: 1234 });
    expect(limited.record).toMatchObject({ ended: 'error', text: 'Starting to answer' });
    const stopped = await turn(scripted([new AdapterError('cancelled', 'Stopped.')]));
    expect(stopped.record.ended).toBe('cancelled');
    expect(stopped.events.some((e) => e.type === 'done')).toBe(false);
  });

  it('stops asking for results after a few rounds, so a turn always ends', async () => {
    const again = 'Checking.\n<tool name="run_check">{"kind":"math","expression":"1+1"}</tool>\n';
    const chat = scripted([again, again, again, again, again, again]);
    const { events, record } = await turn(chat);
    expect(chat.sent).toHaveLength(4);
    expect(events.at(-1)).toEqual({ type: 'done' });
    expect(record.tools).toHaveLength(4);
    expect(record.ended).toBe('done');
  });
});

describe('checkToolCall', () => {
  it('validates arguments and reports what is wrong', () => {
    expect(checkToolCall('run_check', { kind: 'math', expression: '2+2' }, 'open')).toEqual({ ok: true, call: { name: 'run_check', args: { kind: 'math', expression: '2+2' } } });
    expect(checkToolCall('run_check', { kind: 'code', code: 'print(1)' }, 'open')).toMatchObject({ ok: false });
    expect(checkToolCall('suggest_break', { minutes: 500 }, 'open')).toMatchObject({ ok: false });
    expect(checkToolCall('suggest_break', { minutes: 5 }, 'open')).toEqual({ ok: true, call: { name: 'suggest_break', args: { minutes: 5, reason: '' } } });
    expect(checkToolCall('log_observation', { observation: 'made_up' }, 'open')).toMatchObject({ ok: false });
    expect(checkToolCall('log_observation', { observation: 'too_easy', detail: 'x'.repeat(5000) }, 'open')).toMatchObject({ ok: false, error: 'The arguments are too large.' });
  });

  it('allows only harmless tools before the learner has answered', () => {
    for (const name of ['run_check', 'mark_told']) expect(checkToolCall(name, name === 'run_check' ? { kind: 'math', expression: '1' } : {}, 'after_grading')).toMatchObject({ ok: false });
    expect(checkToolCall('log_observation', { observation: 'gave_up' }, 'after_grading')).toMatchObject({ ok: true });
    expect(checkToolCall('suggest_break', { minutes: 5, reason: 'tired' }, 'after_grading')).toMatchObject({ ok: true });
    expect(checkToolCall('mark_told', {}, 'open')).toMatchObject({ ok: true });
  });

  it.each(['constructor', 'toString', 'hasOwnProperty', '__proto__', ''])('refuses the name %j instead of breaking', (name) => {
    expect(checkToolCall(name, {}, 'open')).toEqual({ ok: false, error: `There is no tool called "${name}".` });
  });
});

describe('runCheck', () => {
  it('evaluates with the app’s own evaluator and reports what it cannot do', () => {
    expect(runCheck({ kind: 'math', expression: '0.15 * 200' })).toEqual({ ok: true, value: 30 });
    expect(runCheck({ kind: 'math', expression: '1/0' })).toMatchObject({ ok: false });
    expect(runCheck({ kind: 'math', expression: 'constructor' })).toMatchObject({ ok: false });
    expect(runCheck({ kind: 'math', expression: '2 +' })).toMatchObject({ ok: false });
  });
});
