/**
 * Config do Tailwind compilado no build (relatório item 10): antes o projeto
 * usava o Play CDN (cdn.tailwindcss.com), que é render-blocking, roda um
 * compilador no navegador e é bloqueado pela CSP de produção.
 *
 * As cores `brand` e a variante `print` vinham do `tailwind.config` embutido
 * no index.html; os `safelist` cobrem as classes montadas em runtime no POS
 * (template literals com ${color}), que o scan de conteúdo não enxerga.
 */
/** @type {import('tailwindcss').Config} */
export default {
    content: [
        './index.html',
        './index.tsx',
        './App.tsx',
        './pages/**/*.{ts,tsx}',
        './components/**/*.{ts,tsx}',
        './services/**/*.{ts,tsx}',
        './hooks/**/*.{ts,tsx}',
        './utils/**/*.{ts,tsx}'
    ],
    theme: {
        extend: {
            colors: {
                brand: {
                    50: '#f0f9ff',
                    100: '#e0f2fe',
                    500: '#0ea5e9',
                    600: '#0284c7',
                    700: '#0369a1',
                    900: '#0c4a6e',
                }
            },
            screens: {
                print: { raw: 'print' },
            }
        }
    },
    // Classes montadas em runtime no POS.tsx (template literals com ${color}).
    // Patterns cobrem as utilidades base (o pattern é testado contra a lista de
    // utilidades base, sem variantes); os `hover:` entram como strings
    // explícitas, que passam pelo extrator normal.
    safelist: [
        {
            pattern: /(bg|text|border|shadow)-(blue|slate|emerald|orange|purple|red)-(50|100|500|600|900)/,
            greedy: true
        },
        ...['blue', 'slate', 'emerald', 'orange', 'purple', 'red'].flatMap((color) => [
            `hover:border-${color}-500`,
            `hover:shadow-${color}-100`
        ])
    ]
};
