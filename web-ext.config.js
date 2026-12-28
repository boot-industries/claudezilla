module.exports = {
  sourceDir: './extension',
  artifactsDir: './web-ext-artifacts',
  ignoreFiles: ['.DS_Store', '*.swp', '*.swo', 'AGENTS.md'],
  build: {
    overwriteDest: true,
  },
};
