module.exports = {
  preset: 'jest-expo',
  setupFilesAfterEnv: ['./test/setupAsyncStorage.ts'],
  testPathIgnorePatterns: ['/node_modules/', '/android/', '/ios/', '/dist/'],
};
