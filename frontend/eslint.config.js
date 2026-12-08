import parser from '@typescript-eslint/parser';

export default [
    { ignores: ['dist/**', 'dev-dist/**', 'coverage/**', 'node_modules/**'] },
    {
        files: ['**/*.{ts,tsx}'],
        languageOptions: { parser, parserOptions: { ecmaFeatures: { jsx: true } } },
        rules: {
            'no-debugger': 'error',
            'no-unreachable': 'error',
            'no-unsafe-finally': 'error',
            'no-dupe-else-if': 'error',
        },
    },
];
