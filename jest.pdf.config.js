const base = require('./jest.config.js');

module.exports = {
  ...base,
  testPathIgnorePatterns: ['<rootDir>/node_modules/'],
  testMatch: ['<rootDir>/utils/stage1/importers/pdfImporter.real.test.ts'],
};
