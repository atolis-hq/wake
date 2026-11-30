const modules = [
  'analytics',
  'kernel',
  'connections',
  'artifacts',
  'conversations',
  'work',
  'resources',
  'activities',
  'orchestration',
  'execution',
  'control-plane',
  'integrations',
  'surfaces',
  'bootstrap',
];
const dependencyMap = {
  analytics: ['kernel', 'activities', 'execution', 'orchestration'],
  kernel: [],
  connections: ['kernel'],
  artifacts: ['kernel', 'work'],
  conversations: ['kernel', 'work'],
  work: ['kernel'],
  resources: ['kernel', 'work'],
  activities: ['kernel', 'work', 'resources'],
  orchestration: ['kernel', 'work', 'resources', 'activities', 'execution', 'conversations'],
  execution: ['kernel', 'work', 'resources', 'activities', 'connections'],
  'control-plane': [
    'artifacts',
    'kernel',
    'work',
    'resources',
    'activities',
    'orchestration',
    'execution',
  ],
  integrations: [
    'connections',
    'kernel',
    'work',
    'resources',
    'activities',
    'orchestration',
    'execution',
    'conversations',
  ],
  surfaces: [
    'analytics',
    'connections',
    'kernel',
    'artifacts',
    'work',
    'resources',
    'activities',
    'orchestration',
    'execution',
    'control-plane',
    'integrations',
    'conversations',
  ],
  bootstrap: [
    'analytics',
    'connections',
    'artifacts',
    'kernel',
    'work',
    'resources',
    'activities',
    'orchestration',
    'execution',
    'control-plane',
    'integrations',
    'surfaces',
    'conversations',
  ],
};
// Bootstrap runtime and canonical-event composition register providers; since the
// integrations barrel must not re-export provider namespaces (provider-locality),
// these designated files may reach a provider's own index.ts directly.
const internalBoundaryRules = modules.map((module) => ({
  name: `no-${module}-internals`,
  severity: 'error',
  from: {
    pathNot:
      module === 'bootstrap'
        ? [`^src/${module}/`, '^src/main\\.ts$']
        : module === 'integrations'
          ? [`^src/${module}/`, '^src/bootstrap/(?:composition-root|canonical-events)\\.ts$']
          : `^src/${module}/`,
  },
  to: { path: `^src/${module}/(?!index\\.ts$)` },
}));
// The exemptions above allow provider barrels; they must not
// become a licence to reach a provider's internals.
const compositionRootBarrelRule = {
  name: 'composition-root-provider-barrels-only',
  severity: 'error',
  comment: 'Bootstrap may import a provider barrel, never a module inside one.',
  from: { path: '^src/bootstrap/(?:composition-root|canonical-events)\\.ts$' },
  to: { path: '^src/integrations/(?!index\\.ts$)(?![^/]+/index\\.ts$)' },
};
const mainBootstrapEntrypointRule = {
  name: 'main-bootstrap-entrypoints-only',
  severity: 'error',
  comment:
    'The process entrypoint may select lightweight bootstrap modules before dynamically loading runtime composition.',
  from: { path: '^src/main\\.ts$' },
  to: {
    path: '^src/bootstrap/(?!initialise\\.ts$|version\\.ts$|config/load-config\\.ts$|composition-root\\.ts$|surface-applications\\.ts$)',
  },
};
const undeclaredDependencyRules = Object.entries(dependencyMap).map(([module, dependencies]) => ({
  name: `no-undeclared-${module}-dependency`,
  severity: 'error',
  from: { path: `^src/${module}/` },
  to: { path: `^src/(?!(?:${[module, ...dependencies].join('|')})/)` },
}));

export default {
  forbidden: [
    { name: 'no-circular', severity: 'error', from: {}, to: { circular: true } },
    mainBootstrapEntrypointRule,
    {
      name: 'no-archive-imports',
      severity: 'error',
      from: { path: '^src/' },
      to: { path: '^archive/legacy/' },
    },
    {
      name: 'kernel-has-no-domain-dependencies',
      severity: 'error',
      from: { path: '^src/kernel/' },
      to: { path: '^src/(?!kernel/)' },
    },
    {
      name: 'filesystem-io-stays-in-adapters',
      severity: 'error',
      from: {
        path: '^src/(?!execution/infrastructure/(?:workspace/|transcripts\\.ts$)|bootstrap/|surfaces/web-host/)',
      },
      to: { path: '^node:fs' },
    },
    {
      name: 'eventing-has-no-filesystem-or-wake-dependencies',
      severity: 'error',
      from: { path: '^packages/eventing/src/' },
      to: { path: '^(?:node:fs|src/)' },
    },
    {
      name: 'eventing-filesystem-has-no-wake-dependencies',
      severity: 'error',
      from: { path: '^packages/eventing-filesystem/src/' },
      to: { path: '^src/' },
    },
    {
      name: 'browser-imports-only-surface-transport-contracts',
      severity: 'error',
      from: { path: '^src/surfaces/web/src/' },
      to: { path: '^src/(?!surfaces/(?:web/src/|api/contracts/))' },
    },
    {
      name: 'browser-has-no-node-runtime-dependencies',
      severity: 'error',
      from: { path: '^src/surfaces/web/src/' },
      to: { path: '^node:' },
    },
    ...internalBoundaryRules,
    compositionRootBarrelRule,
    ...undeclaredDependencyRules,
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    exclude: { path: '(^|/)(archive/legacy|dist|node_modules)/' },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: 'tsconfig.json' },
  },
};
