import {
  Component,
  Suspense,
  lazy,
  useMemo,
  useState,
  type ComponentType,
  type ReactNode,
} from 'react';
import {
  Button,
  Panel as Card,
  EmptyState,
  ErrorState,
  LoadingState,
} from '../../components/primitives.js';
import { Hint, Section, SectionHeader } from '../../components/ui/index.js';
import { formatInstant } from './dashboard-format.js';
import styles from './workflow-performance.module.css';

/** A framed panel is one bordered card with flat contents; the rest sit directly on the page. */
function Frame({
  title,
  actions,
  controls,
  framed,
  hideTitle,
  children,
}: {
  readonly title: string;
  readonly actions?: ReactNode;
  readonly controls?: ReactNode;
  readonly framed: boolean;
  readonly hideTitle: boolean;
  readonly children: ReactNode;
}) {
  if (framed)
    return (
      <Card>
        <div className={styles.panelBody}>
          <SectionHeader
            title={title}
            actions={
              actions === undefined ? undefined : (
                <div className={styles.headerActions}>{actions}</div>
              )
            }
          />
          {controls !== undefined && <div className={styles.cardControls}>{controls}</div>}
          {children}
        </div>
      </Card>
    );
  return hideTitle ? (
    <div>{children}</div>
  ) : (
    <Section title={title} actions={actions}>
      {children}
    </Section>
  );
}

/** Catches a panel's chunk-load or render failure so it cannot take the page down. */
class PanelBoundary extends Component<
  {
    readonly title: string;
    readonly framed: boolean;
    readonly onRetry: () => void;
    readonly children: ReactNode;
  },
  { readonly failure: Error | undefined }
> {
  override state = { failure: undefined as Error | undefined };
  static getDerivedStateFromError(failure: Error) {
    return { failure };
  }
  override render() {
    return this.state.failure === undefined ? (
      this.props.children
    ) : (
      <div role="region" aria-label={this.props.title}>
        <Frame title={this.props.title} framed={this.props.framed} hideTitle={false}>
          <ErrorState
            error={
              new Error(`${this.props.title} could not be displayed: ${this.state.failure.message}`)
            }
            retry={this.props.onRetry}
          />
        </Frame>
      </div>
    );
  }
}

/**
 * Lazy-loads one panel's component with its own Suspense and failure boundary. Retrying
 * rebuilds the lazy component so a failed chunk request is attempted again.
 */
export function LazyPanel<Props extends object>({
  title,
  framed = false,
  load,
  props,
}: {
  readonly title: string;
  readonly framed?: boolean;
  readonly load: () => Promise<{ readonly default: ComponentType<Props> }>;
  readonly props: Props;
}) {
  const [attempt, setAttempt] = useState(0);
  const Panel = useMemo(() => lazy(load), [attempt]);
  return (
    <PanelBoundary
      key={attempt}
      title={title}
      framed={framed}
      onRetry={() => setAttempt((n) => n + 1)}
    >
      <Suspense fallback={<PanelLoading title={title} framed={framed} />}>
        <Panel {...props} />
      </Suspense>
    </PanelBoundary>
  );
}

export const PanelLoading = ({
  title,
  framed,
}: {
  readonly title: string;
  readonly framed: boolean;
}) => (
  <div role="region" aria-label={title} aria-busy="true">
    <Frame title={title} framed={framed} hideTitle={false}>
      <LoadingState label={`Loading ${title.toLowerCase()}`} />
    </Frame>
  </div>
);

interface PanelState {
  readonly data: unknown;
  readonly asOf: string | undefined;
  readonly error: Error | null;
  readonly building: boolean;
  readonly updating: boolean;
  readonly stale: boolean;
  readonly refetch: () => void;
}

/** Shared region with its own loading, building, error/retry and previous-result handling. */
export function PanelFrame({
  title,
  framed = false,
  hideTitle = false,
  actions,
  controls,
  cohort,
  state,
  children,
}: {
  readonly title: string;
  readonly framed?: boolean;
  /** Region name only: no visible title (e.g. a row of key figures). */
  readonly hideTitle?: boolean;
  /** Header actions, e.g. an info icon. */
  readonly actions?: ReactNode;
  /** Panel-scoped controls on their own row under the heading, right aligned. */
  readonly controls?: ReactNode;
  /** The workflow and bounds the shown result actually covers, from the response itself. */
  readonly cohort?: string;
  readonly state: PanelState;
  /** Rendered only once there is a result to show. */
  readonly children: ReactNode;
}) {
  const { data, asOf, error, building, updating, stale, refetch } = state;
  return (
    <div role="region" aria-label={title} aria-busy={data === undefined || updating}>
      <Frame
        title={title}
        framed={framed}
        hideTitle={hideTitle}
        actions={actions}
        controls={controls}
      >
        {error !== null && building ? (
          <EmptyState>
            <p>Analytics are still building. Figures appear here once the read models catch up.</p>
            <Button type="button" onClick={refetch}>
              Retry
            </Button>
          </EmptyState>
        ) : error !== null && data === undefined ? (
          <ErrorState error={error} retry={refetch} />
        ) : data === undefined ? (
          <LoadingState label={`Loading ${title.toLowerCase()}`} />
        ) : (
          <>
            {error !== null && (
              <ErrorState
                error={
                  new Error(
                    `Could not refresh ${title.toLowerCase()}: ${error.message}. Showing the previous result.`,
                  )
                }
                retry={refetch}
              />
            )}
            {cohort !== undefined && stale && (
              <p className={styles.note}>
                Previous result: {cohort}
                {asOf !== undefined && ` · updated ${formatInstant(asOf)}`}
              </p>
            )}
            {updating && error === null && <Hint>Updating…</Hint>}
            {children}
          </>
        )}
      </Frame>
    </div>
  );
}
