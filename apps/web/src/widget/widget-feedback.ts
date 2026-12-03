const THUMB_UP =
  '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 10v12"/><path d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z"/></svg>';
const THUMB_DOWN =
  '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 14V2"/><path d="M9 18.12 10 14H4.17a2 2 0 0 1-1.92-2.56l2.33-8A2 2 0 0 1 6.5 2H20a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2.76a2 2 0 0 0-1.79 1.11L12 22a3.13 3.13 0 0 1-3-3.88Z"/></svg>';

/**
 * Sends the visitor's feedback on one answer.
 *
 * @param rating - 1 for thumbs up, -1 for thumbs down.
 * @param comment - The comment, or undefined when only the thumb is sent.
 * @throws When the API refuses or cannot be reached; the bar shows a retry message.
 */
export type SendFeedback = (rating: 1 | -1, comment?: string) => Promise<void>;

/**
 * Builds the thumbs and comment box shown under one answer. A thumb is sent as soon as it is
 * clicked; the comment box then opens, and its text is sent with the same thumb. Clicking the
 * other thumb changes the rating. Everything the visitor typed goes in as `value`, never HTML.
 *
 * @param doc - The document to create nodes in.
 * @param stored - The thumb already stored for this answer, or null.
 * @param send - Sends the feedback for this answer.
 * @returns The bar's root element, class `fb`.
 */
export function feedbackBar(doc: Document, stored: number | null, send: SendFeedback): HTMLElement {
  const bar = doc.createElement('div');
  bar.className = 'fb';
  const thumbs = doc.createElement('div');
  thumbs.className = 'thumbs';
  const up = thumbButton(doc, 'Helpful', THUMB_UP);
  const down = thumbButton(doc, 'Not helpful', THUMB_DOWN);
  thumbs.append(up, down);
  bar.appendChild(thumbs);

  let rating: 1 | -1 | null = stored === 1 || stored === -1 ? stored : null;
  let detail: HTMLElement | null = null;
  // Every send waits for the one before it. The server keeps one row per answer and the last
  // write wins, so two requests in flight at once could land in either order and store the
  // thumb the visitor clicked first.
  let queue: Promise<unknown> = Promise.resolve();
  const sendInOrder: SendFeedback = (value, comment) => {
    const next = queue.then(() => send(value, comment));
    queue = next.catch(() => undefined);
    return next;
  };

  const show = (): void => {
    up.setAttribute('aria-pressed', String(rating === 1));
    down.setAttribute('aria-pressed', String(rating === -1));
  };

  const setDetail = (el: HTMLElement | null): void => {
    detail?.remove();
    detail = el;
    if (el) bar.appendChild(el);
  };

  const failed = (): HTMLElement => {
    const el = doc.createElement('p');
    el.className = 'fb-note fb-error';
    el.setAttribute('role', 'status');
    el.textContent = 'Could not send your feedback. Please try again.';
    return el;
  };

  const commentForm = (value: 1 | -1): HTMLElement => {
    const form = doc.createElement('form');
    form.className = 'fb-form';
    const box = doc.createElement('textarea');
    box.rows = 2;
    box.maxLength = 2000;
    box.placeholder = value === 1 ? 'What helped? (optional)' : 'What was wrong? (optional)';
    box.setAttribute('aria-label', 'Your feedback');
    const submit = doc.createElement('button');
    submit.type = 'submit';
    submit.textContent = 'Send feedback';
    form.append(box, submit);
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const text = box.value.trim();
      if (!text || rating === null) return;
      submit.disabled = true;
      sendInOrder(rating, text).then(
        () => {
          const thanks = doc.createElement('p');
          thanks.className = 'fb-note';
          thanks.setAttribute('role', 'status');
          thanks.textContent = 'Thanks for your feedback.';
          setDetail(thanks);
        },
        () => {
          submit.disabled = false;
          form.querySelector('.fb-error')?.remove();
          form.appendChild(failed());
        },
      );
    });
    queueMicrotask(() => {
      box.focus({ preventScroll: true });
      // The box opens under the last answer, often below the log's visible area.
      form.scrollIntoView?.({ block: 'nearest' });
    });
    return form;
  };

  const choose = (value: 1 | -1): void => {
    if (rating === value) return;
    const before = rating;
    rating = value;
    show();
    sendInOrder(value).then(
      () => {
        if (rating === value) setDetail(commentForm(value));
      },
      () => {
        if (rating !== value) return;
        rating = before;
        show();
        setDetail(failed());
      },
    );
  };

  up.addEventListener('click', () => choose(1));
  down.addEventListener('click', () => choose(-1));
  show();
  return bar;
}

function thumbButton(doc: Document, label: string, icon: string): HTMLButtonElement {
  const b = doc.createElement('button');
  b.type = 'button';
  b.setAttribute('aria-label', label);
  b.title = label;
  b.innerHTML = icon;
  return b;
}
