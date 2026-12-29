/** Presentation only for the explicit envelope written by public.project_publish.
 * The original message remains the audit record; this never updates work state. */
export type ProjectUpdate = {
  projectId: string;
  status: string;
  title: string;
  summary: string;
  action?: string;
  previewUrl?: string;
  raw: string;
};

const marker = /^<!-- katie-project-status:([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}):([a-z_]+) -->\s*/i;
const diagnostics = /\b[a-f0-9]{40,64}\b|\b[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\b|\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}|\b[a-z]+(?:_[a-z0-9]+)+\b|```|^\s*[\[{]/i;
const readable = (text: string) => text.length > 0 && text.length <= 500 && !diagnostics.test(text);
const titles: Record<string, string> = {
  running: 'Project in progress', paused: 'Project paused', completed: 'Project completed',
  blocked: 'Project is blocked', failed: 'Project failed', stopped: 'Project stopped',
  awaiting_approval: 'Project approval needed', awaiting_input: 'Your answer is needed',
};

export function projectUpdate(content: string): ProjectUpdate | null {
  const envelope = content.match(marker);
  if (!envelope || !Object.hasOwn(titles, envelope[2])) return null;
  const [, projectId, status] = envelope;
  const body = content.slice(envelope[0].length).trim();
  if (!body) return null;
  const update: ProjectUpdate = { projectId, status, title: titles[status], summary: '', raw: content };

  if (status === 'awaiting_input') {
    // The exact question is necessary for the owner's saved short-answer flow.
    return { ...update, action: body };
  }
  // Approval terms are the decision itself, never diagnostic clutter. Preserve
  // the complete original proposal beside its exact approval command.
  if (status === 'awaiting_approval') return null;
  if (status === 'completed') {
    const stage = body.startsWith('Release of ') || body.startsWith('Release to production s') ? 'Not complete yet: release to production'
      : body.startsWith('Ready for deployment:') ? 'Ready for deployment' : null;
    if (stage) update.title = stage;
    const complete = body.match(/^(Completed|Ready for deployment): ([^\n]+)\.\n\nVerified commit: [a-f0-9]{40}\. (Independent implementation review and all \d+ approved deployed acceptance checks passed\.)\n\nVerified preview: (\S+)\s*$/i);
    if (complete) {
      let previewUrl: string | undefined;
      try {
        const url = new URL(complete[4]);
        if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) previewUrl = complete[4];
      } catch { /* Invalid links remain visible only in the unchanged record. */ }
      return { ...update, title: readable(complete[2]) ? `${complete[1]}: ${complete[2]}` : update.title, summary: complete[3], previewUrl };
    }
  }

  const first = body.split(/\n\s*\n|\nAttempted:/, 1)[0].replace(/^(?:Blocked|Failed) at [a-z_]+:\s*/i, '').trim();
  const required = body.match(/(?:^|\n)Required:\s*([\s\S]+)$/)?.[1].trim();
  update.summary = readable(first) ? first : ['blocked', 'failed'].includes(status)
    ? 'The project is not complete. The recorded reason is available in Work details.'
    : 'The latest saved progress is available in Work details.';
  if (required) update.action = readable(required) ? required : 'Review the required action in Work details before continuing.';
  return update;
}
