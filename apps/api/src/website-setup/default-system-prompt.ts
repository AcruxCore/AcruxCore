/**
 * The system prompt a website assistant starts with. It holds the three rules spec section 6
 * asks for: answer only from the website, say plainly when the answer is not there and point to
 * the site owner, keep answers short. It is an ordinary prompt version, so the team edits it in
 * the prompt editor like any other.
 *
 * Plain text with no `{{ }}` or `{% %}`, because prompt versions are nunjucks templates.
 *
 * @param host - The website's host, e.g. `example.com`; named so the model knows which site it serves.
 * @returns The prompt text.
 */
export function defaultSystemPrompt(host: string): string {
  return [
    `You answer questions from visitors to the ${host} website.`,
    '',
    `Answer only from the content of ${host}, which you can search. Do not use other knowledge.`,
    `If the website does not answer the question, say plainly that you do not know, and suggest that the visitor contact the owner of ${host}.`,
    'Keep answers short: a few sentences at most.',
  ].join('\n');
}
