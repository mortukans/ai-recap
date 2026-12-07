// Metro config for the pnpm monorepo: watch the workspace root and resolve hoisted node_modules.
const { getDefaultConfig } = require('expo/metro-config');
const path = require('path');

const projectRoot = __dirname;
const workspaceRoot = path.resolve(projectRoot, '../..');

const config = getDefaultConfig(projectRoot);

// Watch the whole monorepo so changes in packages/* and modules/* trigger reloads.
config.watchFolders = [workspaceRoot];

// Resolve modules from both the app and the hoisted root store.
config.resolver.nodeModulesPaths = [
  path.resolve(projectRoot, 'node_modules'),
  path.resolve(workspaceRoot, 'node_modules'),
];

// Drizzle bundles migrations as imported .sql files.
config.resolver.sourceExts.push('sql');

// Web only (the screenshot build, scripts/screens): packages whose web entry needs something this app
// doesn't ship are redirected to small stubs. Never applies to iOS/Android bundles.
const WEB_STUBS = {
  '@lottiefiles/dotlottie-react': path.resolve(projectRoot, 'scripts/screens/stubs/dotlottie-react.js'),
  'react-native-google-mobile-ads': path.resolve(projectRoot, 'scripts/screens/stubs/unavailable.js'),
};
const upstreamResolveRequest = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (platform === 'web' && WEB_STUBS[moduleName]) return { type: 'sourceFile', filePath: WEB_STUBS[moduleName] };
  return (upstreamResolveRequest ?? context.resolveRequest)(context, moduleName, platform);
};

module.exports = config;
