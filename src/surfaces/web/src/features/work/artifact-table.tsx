import { Link } from 'react-router';
import type { WorkDetailResponse } from '../../../../api/contracts/work.js';
import { fmtBytes } from '../../components/format.js';
import { Button } from '../../components/primitives.js';
import { ItemList, ItemRow } from '../../components/ui/index.js';

export type WorkArtifact = WorkDetailResponse['artifacts'][number];

const relationLabels = { granted: 'Granted', shared: 'Shared context' } as const;

/** Artifacts a work item published, or (with `showSource`) ones other work made available to it. */
export function ArtifactTable({
  caption,
  rows,
  showSource = false,
  onView,
}: {
  readonly caption: string;
  readonly rows: readonly WorkArtifact[];
  readonly showSource?: boolean;
  readonly onView: (artifact: WorkArtifact) => void;
}) {
  return (
    <ItemList label={caption}>
      {rows.map((artifact) => (
        <ItemRow
          key={`${artifact.source?.workItemKey ?? ''}/${artifact.revisionId}`}
          title={<a href={artifact.href}>{artifact.path}</a>}
          meta={
            <>
              {showSource && artifact.source !== undefined ? (
                <span>
                  <Link to={`/work/${encodeURIComponent(artifact.source.workItemKey)}`}>
                    {artifact.producer}
                  </Link>{' '}
                  ({relationLabels[artifact.source.relation]})
                </span>
              ) : (
                <span>{artifact.producer}</span>
              )}
              <span>{artifact.mediaType ?? 'binary'}</span>
              {artifact.byteLength !== undefined && <span>{fmtBytes(artifact.byteLength)}</span>}
            </>
          }
          actions={
            /\.md$/i.test(artifact.path) ? (
              <Button
                variant="secondary"
                onClick={() => onView(artifact)}
                aria-label={`View ${artifact.path}`}
              >
                View
              </Button>
            ) : undefined
          }
        />
      ))}
    </ItemList>
  );
}
