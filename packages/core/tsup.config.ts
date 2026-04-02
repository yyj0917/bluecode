import { defineConfig } from 'tsup';

export default defineConfig({
  entry: [
    'src/index.ts',
    'src/swarm/index.ts',
    'src/swarm/mailbox.ts',
    'src/swarm/task-runner.ts',
    'src/swarm/types.ts',
    'src/agents/index.ts',
    'src/agents/types.ts',
    'src/models/index.ts',
    'src/models/types.ts',
    'src/models/token-tracker.ts',
    'src/git/index.ts',
  ],
  format: ['esm'],
  dts: true,
  clean: true,
  sourcemap: true,
  target: 'node22',
});
