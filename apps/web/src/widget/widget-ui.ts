import { textOn } from './accent';
import { renderAnswer } from './render-answer';
import { feedbackBar } from './widget-feedback';
import { WidgetRequestError, type LiveMember, type LiveMode, type WidgetApi, type WidgetConfig, type WidgetTurn } from './widget-api';
import { LiveChannel, SeenRows, type LiveRow } from './widget-live';
import { saveState, type WidgetState } from './widget-storage';
import { WIDGET_CSS } from './widget-styles';

const CHAT_ICON =
  '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>';
const CLOSE_ICON =
  '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>';
const NEW_ICON =
  '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>';

/**
 * The chat button and panel, drawn in a Shadow DOM attached to a host element on the page.
 * Static markup is fixed strings; everything that comes from the API or the visitor goes in
 * through `textContent` or {@link renderAnswer}, never as HTML.
 */
export class ChatWidget {
  private readonly root: ShadowRoot;
  private readonly panel: HTMLElement;
  private readonly log: HTMLElement;
  private readonly input: HTMLTextAreaElement;
  private readonly sendButton: HTMLButtonElement;
  private readonly launcher: HTMLButtonElement;
  private busy = false;
  private restored = false;
  private mode: LiveMode = 'agent';
  private waitingLine: HTMLElement | null = null;
  private waitingTimer: ReturnType<typeof setInterval> | null = null;
  private readonly seen = new SeenRows();
  private readonly channel: LiveChannel;

  /**
   * @param host - The element the shadow root is attached to (appended to `body` by the caller).
   * @param api - The embed's API client.
   * @param config - Title, greeting and colour.
   * @param publicId - The embed's public id, for storage.
   * @param state - This browser's visitor token and current conversation.
   */
  constructor(
    host: HTMLElement,
    private readonly api: WidgetApi,
    private readonly config: WidgetConfig,
    private readonly publicId: string,
    private readonly state: WidgetState,
  ) {
    this.channel = new LiveChannel(api, this.seen, { onMode: (m, member) => this.setMode(m, member), onRow: (r) => this.addLiveRow(r), onClosed: () => this.setMode('agent', null) });
    this.root = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = WIDGET_CSS;
    this.root.appendChild(style);

    const wrap = document.createElement('div');
    wrap.className = 'acx';
    wrap.style.setProperty('--acx-accent', config.color);
    wrap.style.setProperty('--acx-on-accent', textOn(config.color));
    wrap.innerHTML = `
      <section class="panel" role="dialog" aria-label="Chat" hidden>
        <header class="head">
          <h2></h2>
          <button type="button" class="new" aria-label="New conversation" title="New conversation">${NEW_ICON}</button>
          <button type="button" class="close" aria-label="Close chat" title="Close">${CLOSE_ICON}</button>
        </header>
        <div class="log" aria-live="polite"></div>
        <form class="form">
          <textarea rows="1" maxlength="2000" placeholder="Type your question" aria-label="Your message"></textarea>
          <button type="submit">Send</button>
        </form>
        <div class="foot">Powered by <a href="https://acruxcore.com" target="_blank" rel="noopener noreferrer">AcruxCore</a></div>
      </section>
      <button type="button" class="launcher" aria-label="Open chat" aria-expanded="false">${CHAT_ICON}</button>`;
    this.root.appendChild(wrap);

    this.panel = wrap.querySelector('.panel')!;
    this.log = wrap.querySelector('.log')!;
    this.input = wrap.querySelector('textarea')!;
    this.sendButton = wrap.querySelector('.form button')!;
    this.launcher = wrap.querySelector('.launcher')!;
    wrap.querySelector('h2')!.textContent = config.title;

    this.launcher.addEventListener('click', () => this.toggle());
    wrap.querySelector('.close')!.addEventListener('click', () => this.toggle(false));
    wrap.querySelector('.new')!.addEventListener('click', () => this.startOver());
    wrap.querySelector('form')!.addEventListener('submit', (e) => {
      e.preventDefault();
      void this.submit();
    });
    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        void this.submit();
      }
    });
    this.input.addEventListener('input', () => this.grow());
    this.panel.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') this.toggle(false);
    });
    this.showGreeting();
  }

  /** Opens or closes the panel; the first open restores a stored conversation. */
  toggle(open = this.panel.hidden): void {
    this.panel.hidden = !open;
    this.launcher.setAttribute('aria-expanded', String(open));
    this.launcher.setAttribute('aria-label', open ? 'Close chat' : 'Open chat');
    if (open) {
      this.input.focus();
      if (!this.restored) void this.restore();
    }
  }

  /**
   * Loads the stored conversation into the log. Sending and starting over wait until it
   * settles (both return early while `busy`): a message sent meanwhile would land above the old
   * turns, and a start-over would get the old turns appended to the new conversation, or have
   * its new id cleared by this call's 404 handling.
   */
  private async restore(): Promise<void> {
    this.restored = true;
    if (!this.state.conversationId) return;
    this.busy = true;
    this.sendButton.disabled = true;
    try {
      const conv = await this.api.conversation(this.state.conversationId);
      for (const t of conv.messages) this.addTurn(t);
      if (conv.mode !== 'agent') {
        this.setMode(conv.mode, conv.member, conv.waitingSince ? Date.parse(conv.waitingSince) : undefined);
        this.channel.open(this.state.conversationId);
      }
    } catch (err) {
      if (err instanceof WidgetRequestError && err.status >= 400 && err.status < 500 && err.status !== 429) {
        // Deleted by the team, or from an older token: start a new conversation silently.
        this.setConversation(null);
      } else {
        // A dropped connection, a deploy or a rate limit: the conversation (perhaps a live chat
        // with a teammate) still exists, so keep it for the next reload.
        this.addNotice('Could not load this conversation. Check your connection and reload the page.');
      }
    } finally {
      this.busy = false;
      this.sendButton.disabled = false;
    }
  }

  private startOver(): void {
    if (this.busy) return;
    this.channel.close();
    this.seen.clear();
    this.setMode('agent', null);
    this.setConversation(null);
    this.log.replaceChildren();
    this.showGreeting();
    this.input.focus();
  }

  private async submit(): Promise<void> {
    const text = this.input.value.trim();
    if (!text || this.busy) return;
    this.busy = true;
    this.sendButton.disabled = true;
    this.input.value = '';
    this.grow();
    this.addMessage('user', text);
    // A teammate (or the queue for one) answers in a live chat: no agent is working.
    const typing = this.mode === 'agent' ? this.addTyping() : null;
    try {
      let ended = false;
      await this.api.send(text, this.state.conversationId, (e) => {
        if (e.event === 'reply.started' && e.data.conversationId) this.setConversation(e.data.conversationId);
        else if (e.event === 'message.stored') ended = true;
        else if (e.event === 'reply.completed') {
          ended = true;
          typing?.remove();
          if (e.data.conversationId) this.setConversation(e.data.conversationId);
          this.addMessage('assistant', e.data.answer, e.data.runId ? { runId: e.data.runId, rating: null } : undefined);
          this.afterReply(e.data.mode);
        } else if (e.event === 'reply.failed') {
          ended = true;
          typing?.remove();
          this.addNotice(e.data.message);
          this.afterReply(e.data.mode);
        }
      });
      // The stream closed with neither an answer nor an error: the connection dropped mid-reply.
      // The agent may still finish, and the conversation id saved at reply.started lets a
      // reloaded page show the stored answer.
      if (!ended) this.addNotice('The connection was lost. Reload the page to see the answer.');
    } catch (err) {
      typing?.remove();
      if (err instanceof WidgetRequestError && err.status === 404 && this.state.conversationId) {
        // The conversation is gone: the next message starts a new one.
        this.setConversation(null);
        this.addNotice('This conversation has ended. Send your message again to start a new one.');
      } else {
        this.addNotice(err instanceof WidgetRequestError ? err.message : 'Could not reach the assistant. Check your connection and try again.');
      }
    } finally {
      typing?.remove();
      this.busy = false;
      this.sendButton.disabled = false;
      this.input.focus();
    }
  }

  /** Opens the live channel when a reply says a teammate is, or is being, asked for. */
  private afterReply(mode: LiveMode | undefined): void {
    if (!mode || mode === 'agent' || !this.state.conversationId) return;
    this.setMode(mode, null);
    this.channel.open(this.state.conversationId);
  }

  /**
   * Shows the state of the chat: the waiting line while nobody has joined, nothing extra otherwise.
   *
   * @param waitingSince - Epoch ms the wait started (a restored chat); the timer counts from it.
   *   Left out, it counts from now, which is when a live wait has just started.
   */
  private setMode(mode: LiveMode, _member: LiveMember | null, waitingSince?: number): void {
    this.mode = mode;
    if (mode === 'waiting') this.showWaiting(waitingSince);
    else this.hideWaiting();
  }

  private showWaiting(waitingSince?: number): void {
    if (this.waitingLine) return;
    const el = document.createElement('div');
    el.className = 'waiting';
    el.setAttribute('role', 'status');
    // A clock skewed ahead of the server would count from the future; the draw clamps that to 0:00.
    const since = waitingSince !== undefined && Number.isFinite(waitingSince) ? Math.min(waitingSince, Date.now()) : Date.now();
    const draw = (): void => {
      const s = Math.max(0, Math.floor((Date.now() - since) / 1000));
      el.textContent = `Waiting for the team… ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    };
    draw();
    this.waitingTimer = setInterval(draw, 1000);
    this.waitingLine = el;
    this.log.appendChild(el);
    this.log.scrollTop = this.log.scrollHeight;
  }

  private hideWaiting(): void {
    if (this.waitingTimer) clearInterval(this.waitingTimer);
    this.waitingTimer = null;
    this.waitingLine?.remove();
    this.waitingLine = null;
  }

  /** Draws one restored turn; teammate rows are remembered so the live stream does not repeat them. */
  private addTurn(t: WidgetTurn): void {
    if (t.role === 'member' || t.role === 'event') {
      if (!this.seen.add(t.id)) return;
      this.addLiveRow(t.role === 'member' ? { id: t.id, kind: 'member', content: t.content, name: t.name } : { id: t.id, kind: 'event', content: t.content });
    } else {
      this.addMessage(t.role, t.content, t.role === 'assistant' ? { runId: t.runId, rating: t.rating } : undefined);
    }
  }

  /** A teammate's message (name above, initial in a circle) or a centred event line; always plain text. */
  private addLiveRow(row: LiveRow): void {
    const el = document.createElement('div');
    if (row.kind === 'event') {
      el.className = 'event';
      el.textContent = row.content;
    } else {
      const name = row.name ?? 'Team';
      el.className = 'msg member';
      const avatar = document.createElement('div');
      avatar.className = 'avatar';
      avatar.setAttribute('aria-hidden', 'true');
      avatar.textContent = (Array.from(name)[0] ?? '?').toUpperCase();
      const body = document.createElement('div');
      const mname = document.createElement('div');
      mname.className = 'mname';
      mname.textContent = name;
      const mtext = document.createElement('div');
      mtext.className = 'mtext';
      mtext.textContent = row.content;
      body.append(mname, mtext);
      el.append(avatar, body);
    }
    this.append(el);
  }

  /** Adds a row to the log, above the waiting line while it shows, so that line stays last. */
  private append(el: HTMLElement): void {
    this.log.insertBefore(el, this.waitingLine);
    this.log.scrollTop = this.log.scrollHeight;
  }

  private setConversation(id: string | null): void {
    this.state.conversationId = id;
    saveState(this.publicId, this.state);
  }

  private showGreeting(): void {
    if (this.config.greeting) this.addMessage('assistant', this.config.greeting);
  }

  /**
   * @param rate - For an agent answer: its run id and stored thumb, which add the feedback bar
   *   under it. Left out for the visitor's messages and the greeting.
   */
  private addMessage(role: 'user' | 'assistant', text: string, rate?: { runId: string; rating: number | null }): void {
    const el = document.createElement('div');
    el.className = `msg ${role === 'user' ? 'user' : 'bot'}`;
    if (role === 'user') el.textContent = text;
    else el.appendChild(renderAnswer(text, document));
    this.append(el);
    if (rate) {
      const { runId } = rate;
      this.append(feedbackBar(document, rate.rating, (rating, comment) => this.api.feedback(runId, rating, comment)));
    }
  }

  private addNotice(text: string): void {
    const el = document.createElement('div');
    el.className = 'notice';
    el.setAttribute('role', 'status');
    el.textContent = text;
    this.append(el);
  }

  private addTyping(): HTMLElement {
    const el = document.createElement('div');
    el.className = 'typing';
    el.setAttribute('aria-label', 'The assistant is writing');
    el.append(document.createElement('span'), document.createElement('span'), document.createElement('span'));
    this.append(el);
    return el;
  }

  private grow(): void {
    this.input.style.height = 'auto';
    this.input.style.height = `${Math.min(this.input.scrollHeight, 110)}px`;
  }
}
