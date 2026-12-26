/** @type {import('ts-jest').JestConfigWithTsJest} **/
const config = {
  testEnvironment: 'node',
  transform: {
    // title-case is published as an ES module only, which jest cannot load as it is
    '(^.+.tsx?|/node_modules/title-case/.+\\.js)$': [
      'ts-jest',
      {
        diagnostics: {
          exclude: ['**/node_modules/**'],
          ignoreCodes: [
            'TS151001', // Disable If you have issues related to imports, you should consider setting `esModuleInterop` to `true` in your TypeScript configuration file...
          ],
        },
      },
    ],
  },
  transformIgnorePatterns: ['/node_modules/(?!title-case/)'],
};

export default config;
