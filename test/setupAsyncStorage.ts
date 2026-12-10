import AsyncStorage from '@react-native-async-storage/async-storage';

// babel-jest hoists jest.mock above the import, so the mock is in place before first use.
jest.mock('@react-native-async-storage/async-storage', () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.mock factories cannot use import
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

beforeEach(async () => {
  await AsyncStorage.clear();
});
