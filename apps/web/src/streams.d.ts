// amazon-connect-streams ships global typings (namespace `connect`) rather than a module,
// so expose the package as a side-effect-only module and pull its global types in.
/// <reference types="amazon-connect-streams" />
declare module 'amazon-connect-streams';
