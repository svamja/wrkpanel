import { api, duration, h, tildify, uptime, type Block, type ConversationView, type SessionView, type TranscriptMsg } from './api';
import { artifactsDialog, todoInfoDialog } from './dialogs';
import { closeTab, navigate, sessionPath, type Cleanup } from './main';

/**
 * An ended session, read-only (/h/<uid>): what its Claude conversations said, read back from their
 * transcripts. Its terminal screen is gone with its tmux session, so this is not a replay of the
 * screen. **Resume** starts `claude --resume` on a conversation, and this tab becomes its terminal.
 */

const END_LABEL: Record<NonNullable<SessionView['endReason']>, string> = { terminated: 'terminated', exited: 'exited', gone: 'gone' };

function blockEl(b: Block): HTMLElement {
  if (b.kind === 'text') return h('div', { class: 'msg-text' }, b.text);
  if (b.kind === 'tool') return h('div', { class: 'tool-line' }, h('span', { class: 'tool-name' }, `⏺ ${b.name}`), b.summary ? h('span', { class: 'tool-summary' }, b.summary) : null);
  const lines = b.text ? b.text.split('\n').length : 0;
  return h(
    'details',
    { class: b.error ? 'tool-result error' : 'tool-result' },
    h('summary', {}, b.error ? 'error' : lines ? `output · ${lines} ${lines === 1 ? 'line' : 'lines'}` : 'no output'),
    b.text ? h('pre', {}, b.text) : null,
  );
}

function messageEl(m: TranscriptMsg): HTMLElement {
  return h(
    'div',
    { class: `msg msg-${m.role}`, title: m.at ? new Date(m.at).toLocaleString() : '' },
    ...m.blocks.map(blockEl),
  );
}

export function historyView(root: HTMLElement, uid: string): Cleanup {
  document.title = 'wrkpanel';
  const title = h('span', { class: 'bar-name' }, 'Loading…');
  const where = h('span', { class: 'bar-cwd' });
  const state = h('span', { class: 'bar-state' });
  const body = h('div', { class: 'transcript' });
  const scroller = h('div', { class: 'transcript-wrap' }, body);

  const todoInfo = todoInfoDialog();
  const infoBtn = h('button', { class: 'icon', hidden: true, title: 'Started from a todo: show it', 'aria-label': 'Show the todo this session was started from' }, 'ⓘ');
  const artifacts = artifactsDialog();
  const artifactsBtn = h('button', { class: 'quiet', hidden: true, title: 'claude.ai artifacts this session published, updated or read' }, 'Artifacts');
  const resumeBtn = h('button', { class: 'primary', disabled: true, title: 'Start this session again with claude --resume' }, 'Resume');

  root.append(
    h(
      'main',
      { class: 'session history' },
      h(
        'header',
        { class: 'bar' },
        h('div', { class: 'bar-title' }, title, infoBtn, where),
        state,
        artifactsBtn,
        resumeBtn,
        h('button', { class: 'icon close', title: 'Close tab', 'aria-label': 'Close tab', onclick: closeTab }, '✕'),
      ),
      scroller,
    ),
    todoInfo.el,
    artifacts.el,
  );

  let disposed = false;
  /** Every Resume button: all are disabled while one resume runs. */
  const resumeButtons: HTMLButtonElement[] = [resumeBtn];

  async function resume(conversation?: string): Promise<void> {
    for (const b of resumeButtons) b.disabled = true;
    try {
      const s = await api.resume(uid, conversation);
      if (!disposed) navigate(sessionPath(s.id), true); // this tab becomes the session's terminal
    } catch (err) {
      alert(`Resume failed: ${(err as Error).message}`);
      if (!disposed) load(); // it may have been resumed elsewhere meanwhile
    }
  }

  function conversationEl(c: ConversationView, i: number, all: ConversationView[]): HTMLElement {
    const many = all.length > 1;
    let resumeThis: HTMLButtonElement | null = null;
    if (many) {
      resumeThis = h('button', { class: 'quiet', disabled: !c.exists, title: 'Resume this conversation with claude --resume' }, 'Resume this conversation');
      const btn = resumeThis;
      btn.addEventListener('click', () => void resume(c.claudeSessionId));
      resumeButtons.push(btn);
    }
    return h(
      'section',
      { class: 'conv' },
      many || !c.exists
        ? h(
            'div',
            { class: 'conv-head' },
            h('span', {}, `${many ? `Conversation ${i + 1} of ${all.length} · ` : ''}started ${new Date(c.started).toLocaleString()}`),
            resumeThis,
          )
        : null,
      !c.exists
        ? h('div', { class: 'conv-note' }, 'Its transcript is no longer on disk (Claude removes old ones), so it can be neither shown nor resumed.')
        : c.messages.length
          ? null
          : h('div', { class: 'conv-note' }, 'Nothing was said in this conversation.'),
      c.truncated ? h('div', { class: 'conv-note' }, 'Long conversation: only its latest part is shown.') : null,
      ...c.messages.map(messageEl),
    );
  }

  function show(v: SessionView): void {
    title.textContent = v.name;
    where.textContent = tildify(v.cwd, v.home);
    document.title = `${v.name} (ended) · wrkpanel`;
    infoBtn.hidden = !v.prompt;
    infoBtn.onclick = () => todoInfo.show(v);
    artifactsBtn.hidden = !v.artifacts.length;
    artifactsBtn.textContent = `Artifacts · ${v.artifacts.length}`;
    artifactsBtn.onclick = () => artifacts.open(`Artifacts in ${v.name}`, v.artifacts);
    if (v.ended !== null && v.endReason) {
      state.textContent = `${END_LABEL[v.endReason]} ${uptime(v.ended)} ago · ran ${duration(v.ended - v.created)}`;
      state.title = `Started ${new Date(v.created).toLocaleString()}\nEnded ${new Date(v.ended).toLocaleString()}`;
    }
    state.className = 'bar-state ended';
    resumeButtons.length = 1;
    resumeBtn.disabled = !v.conversations.some((c) => c.exists);
    if (!v.conversations.length) {
      resumeBtn.title = 'No Claude conversation was recorded for this session';
      body.replaceChildren(
        h('div', { class: 'conv-note' }, 'No Claude conversation was recorded for this session. Only sessions that report status keep one.'),
      );
      return;
    }
    body.replaceChildren(...v.conversations.map(conversationEl));
    scroller.scrollTop = scroller.scrollHeight; // the latest turn, like a terminal
  }

  function load(): void {
    api
      .sessionView(uid)
      .then((v) => {
        if (disposed) return;
        // Resumed (here or elsewhere): its terminal is the live view.
        if (v.state === 'running') return navigate(sessionPath(v.tmuxId), true);
        show(v);
      })
      .catch((err) => {
        if (disposed) return;
        title.textContent = 'Could not load this session';
        body.replaceChildren(h('div', { class: 'conv-note error' }, (err as Error).message));
      });
  }
  resumeBtn.addEventListener('click', () => void resume());
  load();

  return () => {
    disposed = true;
    todoInfo.el.remove();
    artifacts.el.remove();
  };
}
