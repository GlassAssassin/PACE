# 13. UX and screens

**Design:**
- calm, focused and responsive;
- a desktop-window-first layout that still works at phone widths;
- light and dark themes;
- large touch targets;
- progress always visible;
- keyboard shortcuts.

The app has no browser chrome, so it needs its own back navigation and a header with the profile switcher.

**Accessibility:** WCAG 2.2 AA, including:
- screen-reader labels, captions and transcripts for all audio;
- a dyslexia-friendly font toggle;
- adjustable text size;
- reduced motion;
- an extended-time option;
- keyboard paths for every widget and assessment task.

## Screens

1. **Welcome and setup:** the AI engine check (ready / not installed / not signed in), privacy, Demo mode (spec/06 §6.2).
2. **Profile picker and create profile.**
3. **Assessment player:** parts 1–3, pause and resume, accommodations. After part 1: "Lessons are unlocked."
4. **Today:**
   - the minutes for today and the Quick / Standard / Deep buttons;
   - the plan (reviews → lesson → new);
   - the "welcome back" amnesty line when it applies;
   - a reminder that assessment parts remain, when they do.
5. **Skills list.**
6. **New Skill wizard:** wizard → teachability result → equipment checklist → course outline (approve or request changes) → placement walk (or skip).
7. **Skill dashboard:**
   - the level and its framework equivalent;
   - the concept map, colored by mastery (`concept_minimap`);
   - what's next, the next exam, the capstone;
   - retention at 7, 30 and 90 days for this skill.
8. **Lesson player:**
   - the segments in order;
   - the **prediction box** that unlocks the explanation;
   - the hint ladder;
   - the **confidence row** before any feedback;
   - "Just tell me";
   - Explain differently;
   - Report a problem;
   - the tutor panel or sheet.
9. **Review session:** free recall, the confidence row, feedback after grading, the ask-again loop, and growth lines at milestones.
10. **Level exam and capstone:** submission and results, with component scores and the policy that was applied.
11. **How you learn** (spec/07 §7.9): the summary, the playbook in effect, trait cards with statuses, experiment readouts, the adaptation log with undo, and Retake.
12. **Proposals:** at most 3 adaptation proposals, each with Apply / Not now / "Why am I seeing this?".
13. **Settings:**
    - the AI engine and Usage;
    - data and privacy: "What was sent", retention, export, import, delete;
    - accessibility;
    - momentum lines on or off;
    - reminders;
    - advanced prompts;
    - Credits.

## Interaction rules that tests must enforce

- **Prediction gate:** the resolve content isn't in the DOM until the prediction is submitted or "I have no idea" is tapped.
- **Confidence before feedback:** no correctness signal (color, icon, text, sound) appears before the confidence pick or skip.
- **Protected items:** their answer keys aren't sent to the browser before the reveal policy allows it (spec/08 §8.5).
- **"Need more information"** appears at most once per session, never in Quick mode, and always has Skip.
- **Coming back after a break:** the welcome-back flow never shows the total overdue count as a number.
