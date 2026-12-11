import eslintJs from '@eslint/js';
import globals from 'globals';

const HTML_PROPERTY = '/^(innerHTML|outerHTML|srcdoc)$/';
const HTML_METHOD =
  '/^(insertAdjacentHTML|createContextualFragment|setHTMLUnsafe|parseHTMLUnsafe)$/';

/** @param {{properties: boolean}} options */
const noHtmlSinks = ({ properties }) => [
  'error',
  {
    selector: `AssignmentExpression[left.property.name=${HTML_PROPERTY}], AssignmentExpression[left.computed=true][left.property.value=${HTML_PROPERTY}]`,
    message: 'Build DOM nodes; never assign HTML.',
  },
  ...(properties
    ? [
        {
          selector: `Property[key.name=${HTML_PROPERTY}], Property[key.value=${HTML_PROPERTY}]`,
          message: 'Build DOM nodes; never pass HTML to Object.assign or a constructor.',
        },
      ]
    : []),
  {
    selector: `CallExpression[callee.property.name=${HTML_METHOD}], CallExpression[callee.computed=true][callee.property.value=${HTML_METHOD}], CallExpression[callee.object.name='document'][callee.property.name=/^(write|writeln)$/], CallExpression[callee.object.name='document'][callee.computed=true][callee.property.value=/^(write|writeln)$/]`,
    message: 'No HTML string sinks.',
  },
  {
    selector:
      "CallExpression[callee.property.name='setAttribute'][arguments.0.value=/^(srcdoc|on[a-z]+)$/i]",
    message: 'No HTML or script attributes.',
  },
  {
    selector:
      "CallExpression[callee.name=/^(eval|Function)$/], NewExpression[callee.name='Function']",
    message: 'No dynamic code.',
  },
  {
    selector: 'VariableDeclarator > Identifier.id[name=/^[ab]$/]',
    message: 'a and b only name the two sides of a comparison or a swap.',
  },
  {
    selector: ':function[params.length!=2] > Identifier.params[name=/^[ab]$/]',
    message: 'a and b only name the two sides of a comparison or a swap.',
  },
];

export default [
  { ignores: ['node_modules/', 'coverage/', 'src/web/js/vendor/'] },
  eslintJs.configs.recommended,
  {
    languageOptions: { ecmaVersion: 2024, sourceType: 'module' },
    rules: {
      curly: ['error', 'all'],
      eqeqeq: ['error', 'always'],
      'id-length': [
        'error',
        {
          min: 3,
          properties: 'never',
          exceptions: ['i', 'j', 'k', 'a', 'b', 'req', 'res', 'err'],
        },
      ],
      'no-nested-ternary': 'error',
      'no-var': 'error',
      'prefer-const': 'error',
      'object-shorthand': 'error',
      'no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
      'no-restricted-syntax': noHtmlSinks({ properties: true }),
    },
  },
  {
    files: ['bin/**', 'src/server/**', 'test/**', '*.config.js'],
    languageOptions: { globals: globals.node },
  },
  {
    files: ['test/**'],
    rules: {
      'no-restricted-syntax': noHtmlSinks({ properties: false }),
      'id-length': [
        'error',
        {
          min: 3,
          properties: 'never',
          exceptions: ['i', 'j', 'k', 'a', 'b', 't', 'req', 'res', 'err'],
        },
      ],
    },
  },
  {
    files: ['test/web/dom/**'],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
  },
  {
    files: ['src/web/js/main.js', 'src/web/js/ui/**'],
    languageOptions: { globals: globals.browser },
  },
  {
    files: ['src/web/js/net/**'],
    languageOptions: {
      globals: {
        fetch: 'readonly',
        AbortController: 'readonly',
        TextDecoder: 'readonly',
        setTimeout: 'readonly',
        clearTimeout: 'readonly',
      },
    },
  },
  { files: ['src/web/js/lib/**'], languageOptions: { globals: { URL: 'readonly' } } },
  {
    files: ['src/server/**'],
    ignores: ['src/server/sdk.js'],
    rules: {
      'no-restricted-syntax': [
        ...noHtmlSinks({ properties: true }),
        {
          selector: "ImportExpression[source.value='@anthropic-ai/claude-agent-sdk']",
          message: 'Only src/server/sdk.js imports the SDK.',
        },
      ],
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: '@anthropic-ai/claude-agent-sdk',
              message: 'Only src/server/sdk.js imports the SDK.',
            },
          ],
        },
      ],
    },
  },
];
