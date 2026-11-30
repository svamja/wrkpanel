/**
 * The todo types a new database starts with (db.ts, migration 3). Prose is split into source lines
 * only to keep them short here; the lines are joined with spaces. After that they are ordinary rows:
 * editing or deleting one never brings it back. "None" is not a row: a todo with no type.
 */
export const SEED_TYPES: { name: string; mode: string; isDefault: boolean; instructions: string }[] = [
  {
    name: 'Goal (fire and forget)',
    mode: 'auto',
    isDefault: false,
    instructions: [
      'Work on this to completion without stopping to ask me questions. When something is unclear, choose',
      'the most reasonable option, note it, and keep going. Check your work (build, typecheck, tests) before',
      'finishing. End with a short summary: what you did, the assumptions you made, and anything left undone.',
      "Don't commit or push unless this project's instructions say to.",
    ].join(' '),
  },
  {
    name: 'Goal (plan, review, push)',
    mode: 'plan',
    isDefault: true,
    instructions: [
      '1. Explore the code and write a plan; wait for my approval.',
      '2. Implement it.',
      '3. Check it (build, typecheck, tests) and fix any failures.',
      '4. Review your own diff for bugs and leftovers, and fix what you find.',
      "5. Commit with a clear message and push, following this project's git instructions.",
      "Stop and ask me if a step fails in a way you can't fix.",
    ].join('\n'),
  },
  {
    name: 'Grilling session',
    mode: '',
    isDefault: false,
    instructions: [
      "Don't write or change any code. Interview me about this until we fully understand it together.",
      'Ask one question at a time, each with your recommended answer and why. Go down each branch of the',
      'decision tree, resolving dependencies between decisions in order. When I say we are done, summarize',
      'the decisions we made and the open questions.',
    ].join(' '),
  },
  {
    name: 'Plan',
    mode: 'plan',
    isDefault: false,
    instructions: [
      "Only plan: don't change any files. Read the relevant code, then write an implementation plan: the",
      'approach, the files to change, the steps in order, the risks, and how to verify it. List the',
      'questions I need to answer before work starts.',
    ].join(' '),
  },
  {
    name: 'Artifact creation',
    mode: '',
    isDefault: false,
    instructions: [
      'The result should be a claude.ai artifact (a page or a doc), not files in this repo. Collect what you',
      'need from the code and context, build it, publish it, and give me the link. Ask me first if the',
      "audience or purpose isn't clear.",
    ].join(' '),
  },
];
