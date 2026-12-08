const parser = require('@typescript-eslint/parser');
const plugin = require('@typescript-eslint/eslint-plugin');
module.exports = [
    { ignores: ['dist/**', 'node_modules/**'] },
    {
        files: ['src/**/*.ts'],
        languageOptions: { parser, parserOptions: { ecmaVersion: 'latest', sourceType: 'module' } },
        plugins: { '@typescript-eslint': plugin },
        rules: {
            ...plugin.configs.recommended.rules,
            '@typescript-eslint/no-explicit-any': 'off',
            '@typescript-eslint/no-namespace': 'off',
            '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrorsIgnorePattern: "^_" }],
            '@typescript-eslint/no-require-imports': 'off',
            'no-debugger': 'error',
            'no-unreachable': 'error',
        },
    },
];
