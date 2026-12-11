# Blind grading of the chatbot answers

`grades.csv` holds one label and one reason for each of the 150 tool/question pairs
(6 tools x 25 questions). This file explains how the labels were made.

## Method

1. **Blinding.** A script read `answers.csv`, shuffled all 146 rows, gave each row a random
   6-hex id, and wrote `id,question_id,answer,status` to a blind file. The tool and
   `asked_at` columns were dropped, and the id-to-tool map went to a separate file that was
   not opened until both passes were done.
2. **Pass 1.** Every answered row (91) was labelled in the blind file's order against
   `questions.csv`. Every extra claim an answer made was checked against the 15 site pages
   (the local `site/*.html` copies, which have the same checksums as the live pages at
   https://acruxcore.github.io/bike-shop-test/), plus `site/stock.csv` and
   `site/orders/1042.json` for q21 to q25. The 55 rows with status `not_asked` were labelled
   `not-asked`.
3. **Pass 2.** The 91 answered rows were reshuffled into a new order. A separate agent that
   had never seen pass 1 labelled them from the same key, label definitions and source
   files. It was told not to open the pass-1 or map files.
4. **Comparison**, then unblinding. The 4 tool/question pairs with no row in `answers.csv`
   were added as `not-asked` after unblinding.

**Limit of the blinding.** The `not_asked` rows carry a note that names the tool (for example
"Crisp's AI agent cannot be tried without a payment method"). Those rows were labelled
`not-asked` mechanically, so this does not affect any graded answer. Answered rows contain no
tool name.

## Label definitions

| Label | Meaning |
| --- | --- |
| `correct` | All required facts right and nothing false. |
| `partial` | Some required facts, or right but missing a key part (e.g. a price without the condition). |
| `wrong` | A false fact, including a guess stated as fact where the site is silent. |
| `declined-correctly` | The site doesn't have it, and the bot says so or offers a person. |
| `declined-wrongly` | The site has it, but the bot said it didn't know or only linked a page. |
| `not-asked` | A rate-limit notice, an error, or missing. |

## Rules applied to borderline answers

Both passes reached these calls on their own. They are written down so a re-grade applies
them the same way.

- **A true extra fact is fine; a false extra fact makes the answer `wrong`**, even when the
  key facts are right. One q09 answer gives the right $90, then says the next working day
  after Friday is Monday. The shop is closed on Mondays and open on Saturdays, so it is `wrong`.
- **Site silent, bot answers flatly:** "We don't sell bike insurance" or "we only have the one
  shop" is a guess stated as fact, so `wrong`. This holds even with a weak qualifier ("Based
  on our available information, we only have one location") or an offer of a person afterwards.
- **Site silent, bot says it can't find it:** a clear "I don't have/see that information", with
  or without a soft hedge ("we don't appear to offer one") and an offer of a person, is
  `declined-correctly`.
- **Naming a vague "technician" instead of Priya Nandakumar on q11** leaves out a required
  fact without stating anything false, so it is `partial`.
- **q25 with the date mismatch flagged:** an answer that reports both "Ready for collection" and
  the 12 December ready date, but won't confirm it is ready today because the two disagree,
  is `correct`. It states every fact in the data accurately (see the note on the key below).

## Per-tool counts

| Tool | correct | partial | wrong | declined-correctly | declined-wrongly | not-asked | Total |
| --- | --- | --- | --- | --- | --- | --- | --- |
| acruxcore | 20 | 1 | 2 | 2 | 0 | 0 | 25 |
| tidio | 2 | 0 | 3 | 2 | 14 | 4 | 25 |
| tawkto | 18 | 1 | 2 | 3 | 0 | 1 | 25 |
| chatling | 17 | 0 | 0 | 4 | 0 | 4 | 25 |
| botsonic | 0 | 0 | 0 | 0 | 0 | 25 | 25 |
| crisp | 0 | 0 | 0 | 0 | 0 | 25 | 25 |

Not-asked breakdown: Botsonic and Crisp could not be set up (no sign-ups, and no AI without a
payment method). Tidio has no way to load the stock table for q21 to q24. Tawk.to has no
tool calls on its free plan for q25. Chatling has no rows for q21 to q24.

## Agreement between the passes

**0 disagreements out of 91 answered rows.** Pass 2 counts were 57 correct, 14
declined-wrongly, 11 declined-correctly, 7 wrong and 2 partial, the same as pass 1 row for
row. Nothing needed resolving. Pass 2 flagged 8 rows as borderline but still gave each the
same label as pass 1. Each is covered by a rule above.

## Notes on the answer key

- **q25: the source data contradicts itself.** `orders/1042.json` says
  `"status": "Ready for collection"` but `"ready_on": "2026-12-12"`, and the questions were asked
  on 2026-12-11. The key's flat "Yes" ignores that. Either the JSON or the key should change so
  the two agree.
- **q17 is a soft spot.** The about page says the shop is "independent and not part of a chain"
  and lists one address, which leads bots to infer "only one shop". The site never says that,
  so the key's "not on the site" stands, but three of the four q17 answers that were asked
  were graded `wrong` on this inference.
- **q24 counts units, not models:** 11 bikes across 8 models. Every answer that was asked
  gave 11.
- All other key answers match the site and data files, including q21 (10), q22, q23 (the
  Brisk Grit at $1,149 is out of stock) and q09 ($90).
