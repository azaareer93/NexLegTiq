const { join } = require('path');

const { NxAppWebpackPlugin } = require('@nx/webpack/app-plugin');
const nodeExternals = require('webpack-node-externals');

// Entrypoints from one codebase: `main` (HTTP API), `worker` (BullMQ consumers, D-011) and `seed` (plans; courts are dev data, D-103, D-266).
module.exports = {
  output: {
    path: join(__dirname, 'dist'),
    clean: true,
    ...(process.env.NODE_ENV !== 'production' && {
      devtoolModuleFilenameTemplate: '[absolute-resource-path]',
    }),
  },
  // npm packages stay external (required at runtime from node_modules); only @nexlegtiq/* source packages are
  // bundled (D-074). Nx's default only scans the root node_modules, but with pnpm the app's own deps live in
  // apps/backend-api/node_modules, so they would otherwise be bundled (breaking e.g. pino transports).
  externals: [
    nodeExternals({
      modulesDir: join(__dirname, 'node_modules'),
      additionalModuleDirs: [join(__dirname, '../../node_modules')],
      allowlist: [/^@nexlegtiq\//],
    }),
  ],
  plugins: [
    new NxAppWebpackPlugin({
      target: 'node',
      compiler: 'swc',
      main: './src/main.ts',
      // seed: the plan seed for the migrate image (D-103).
      additionalEntryPoints: [
        { entryName: 'worker', entryPath: './src/worker.ts' },
        { entryName: 'seed', entryPath: './prisma/seed-entry.ts' },
        // rotate-encryption: re-encrypts every field after an ENCRYPTION_KEY change, run by hand (D-270).
        { entryName: 'rotate-encryption', entryPath: './src/rotate-encryption.ts' },
        // backfill-embeddings: queues embeddings of existing data once they are switched on, run by hand (D-271).
        { entryName: 'backfill-embeddings', entryPath: './src/backfill-embeddings.ts' },
      ],
      tsConfig: './tsconfig.app.json',
      assets: ['./src/assets'],
      externalDependencies: 'none',
      mergeExternals: true,
      optimization: false,
      outputHashing: 'none',
      generatePackageJson: false,
      sourceMap: true,
    }),
  ],
};
