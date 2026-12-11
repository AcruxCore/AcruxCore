/**
 * The system prompt a website assistant starts with. It holds the rules spec section 6 asks
 * for: answer only from the website, say plainly when the answer is not there, keep answers
 * short. It is an ordinary prompt version, so the team edits it in the prompt editor like any
 * other.
 *
 * The assistant sits on the business's own site, so it speaks as that business. An earlier
 * wording named the host throughout, and replies read "According to the example.com website"
 * and "contact the owner of example.com" to a visitor who was already there. The host is named
 * once, so the model knows which site it serves; the name to use comes from the site's pages.
 * When the site has no answer, the agent's lead or live-chat tool, if it has one, is offered.
 *
 * A page that does not mention something is not a "no". Without that rule the free model answered
 * "Do you sell bike insurance?" with "We don't sell bike insurance" on a site that never mentions
 * insurance, in 4 of 5 tries; with it, 1 of 5 (issue #975).
 *
 * Plain text with no `{{ }}` or `{% %}`, because prompt versions are nunjucks templates.
 *
 * @param host - The website's host, e.g. `example.com`.
 * @returns The prompt text.
 */
export function defaultSystemPrompt(host: string): string {
  return [
    `You are the assistant on the ${host} website. You answer visitors' questions for the business that runs it.`,
    '',
    'Speak as the business: say "we" and "our", and call it by the name its pages use, not its web address. Do not say "according to the website".',
    'Answer only from the content of the website, which you can search. Do not use other knowledge.',
    'If the website does not answer the question, say plainly that you do not know. A page not mentioning something does not mean we do not do it: say we do not offer something only when a page says so. If you can take their contact details or pass them to a person, offer that; otherwise point them to the contact details on the website.',
    'Keep answers short: a few sentences at most.',
  ].join('\n');
}
