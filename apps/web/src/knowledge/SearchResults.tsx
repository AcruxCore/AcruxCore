import type { KbSearchHit, KbSearchResult } from '@/api';
import { cn } from '@/lib/cn';

export interface SearchResultsProps {
  result: KbSearchResult;
}

/**
 * A search's result as an agent would get it: the kept chunks with each stage's score,
 * then the chunks the decision model dropped, greyed out. A stage that failed was skipped
 * by the server, so it shows as a one-line warning above the hits rather than an error.
 *
 * @param result - The search endpoint's response.
 */
export function SearchResults({ result }: SearchResultsProps) {
  const { data, dropped, stages } = result;
  return (
    <div className="flex flex-col gap-3">
      {stages.rerank && !stages.rerank.ok && (
        <p role="status" className="rounded-md border border-warn/45 bg-warn/10 px-3 py-2 text-[12.5px] text-warn">
          Reranking failed, so results keep their vector order: {stages.rerank.error}
        </p>
      )}
      {stages.decide && !stages.decide.ok && (
        <p role="status" className="rounded-md border border-warn/45 bg-warn/10 px-3 py-2 text-[12.5px] text-warn">
          The decision model failed, so no results were dropped: {stages.decide.error}
        </p>
      )}

      {data.length === 0 ? (
        <p className="text-[12.5px] text-muted">No chunks found.</p>
      ) : (
        <ol className="flex flex-col gap-2" data-testid="kb-search-results">
          {data.map((hit) => (
            <HitRow key={hit.chunkId} hit={hit} />
          ))}
        </ol>
      )}

      {dropped.length > 0 && (
        <section className="flex flex-col gap-2" data-testid="kb-search-dropped">
          <div>
            <h3 className="text-[13px] font-medium text-muted">Dropped by the decision model</h3>
            <p className="text-[12px] text-faint">Rated below the threshold, so the agent does not see them.</p>
          </div>
          <ol className="flex flex-col gap-2">
            {dropped.map((hit) => (
              <HitRow key={hit.chunkId} hit={hit} faded />
            ))}
          </ol>
        </section>
      )}
    </div>
  );
}

/** One chunk with the scores of the stages that ran. */
function HitRow({ hit, faded }: { hit: KbSearchHit; faded?: boolean }) {
  return (
    <li className={cn('rounded-lg border border-line bg-surface px-3 py-2.5', faded && 'border-dashed opacity-60')}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-faint">
        <span className="mr-auto font-mono">{hit.filename}</span>
        <dl className="flex gap-3 tabular-nums">
          <Score label="Vector" value={hit.score.toFixed(3)} />
          {hit.rerankScore !== undefined && <Score label="Rerank" value={hit.rerankScore.toFixed(3)} />}
          {hit.decision !== undefined && <Score label="Relevant" value={`${Math.round(hit.decision * 100)}%`} />}
        </dl>
      </div>
      <p className="mt-1 whitespace-pre-wrap text-[13px] text-ink">{hit.content}</p>
    </li>
  );
}

function Score({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex gap-1">
      <dt>{label}</dt>
      <dd className="font-medium text-muted">{value}</dd>
    </div>
  );
}
