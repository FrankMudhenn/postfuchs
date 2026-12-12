const visibleNames = new Set([
  'alt',
  'title',
  'placeholder',
  'aria-label',
  'aria-description',
  'aria-roledescription',
  'aria-valuetext',
  'aria-placeholder',
  'label',
  'text',
  'message',
  'hint',
  'description',
  'caption',
  'heading',
  'summary',
])
const visibleSuffix =
  /(?:Label|Title|Text|Message|Hint|Description|Placeholder|Caption|Heading)$/u

// Product names, technical abbreviations, and the currency symbol can stand alone.
const sharedWords = new Set([
  'PostFuchs',
  'Post',
  'Fuchs',
  'IBAN',
  'BIC',
  'GiroCode',
  'AGPL',
  'PDF',
  '€',
])
const classFunctions = new Set(['cn', 'clsx', 'cva'])
const intlFormatters = new Set([
  'DateTimeFormat',
  'NumberFormat',
  'ListFormat',
  'PluralRules',
  'RelativeTimeFormat',
  'Collator',
])
const localeMethods = new Set([
  'toLocaleString',
  'toLocaleDateString',
  'toLocaleTimeString',
  'localeCompare',
  'toLocaleLowerCase',
  'toLocaleUpperCase',
])

function staticText(node) {
  if (node?.type === 'Literal' && typeof node.value === 'string')
    return node.value
  if (node?.type === 'TemplateLiteral' && node.expressions.length === 0) {
    return node.quasis[0].value.cooked
  }
}

function propertyName(key, computed) {
  if (!computed && key.type === 'Identifier') return key.name
  return staticText(key)
}

function valueName(parent, node) {
  if (parent.value !== node) return
  if (parent.type === 'JSXAttribute') return parent.name.name
  if (parent.type === 'Property')
    return propertyName(parent.key, parent.computed)
}

function bindingName(parent, node) {
  if (
    parent.type === 'VariableDeclarator' &&
    parent.init === node &&
    parent.id.type === 'Identifier'
  )
    return parent.id.name
  return valueName(parent, node)
}

function isValueWrapper(parent, node) {
  switch (parent.type) {
    case 'ConditionalExpression':
      return parent.consequent === node || parent.alternate === node
    case 'LogicalExpression':
      return true
    case 'JSXExpressionContainer':
    case 'TSAsExpression':
    case 'TSNonNullExpression':
    case 'TSSatisfiesExpression':
    case 'TSTypeAssertion':
      return parent.expression === node
    default:
      return false
  }
}

function isVisibleValue(node) {
  let value = node
  while (value.parent && isValueWrapper(value.parent, value))
    value = value.parent
  const parent = value.parent
  if (
    value.type === 'JSXExpressionContainer' &&
    (parent?.type === 'JSXElement' || parent?.type === 'JSXFragment')
  )
    return true
  const name = parent && bindingName(parent, value)
  return (
    typeof name === 'string' &&
    (visibleNames.has(name) || visibleSuffix.test(name))
  )
}

function isTechnicalText(node) {
  for (let child = node; child.parent; child = child.parent) {
    const parent = child.parent
    if (valueName(parent, child) === 'className') return true
    switch (parent.type) {
      case 'ImportDeclaration':
      case 'ImportExpression':
      case 'ExportNamedDeclaration':
      case 'ExportAllDeclaration':
        if (parent.source === child) return true
        break
      case 'Property':
      case 'TSPropertySignature':
      case 'TSMethodSignature':
        if (parent.key === child) return true
        break
      case 'TSLiteralType':
      case 'TSTemplateLiteralType':
      case 'TSImportType':
        return true
      case 'CallExpression':
        if (
          parent.callee.type === 'Identifier' &&
          classFunctions.has(parent.callee.name) &&
          parent.arguments.includes(child)
        )
          return true
        break
    }
  }
  return false
}

// Separators such as '·' or '–' carry no words to translate.
const hasLetter = (text) => /\p{L}/u.test(text)

function isSentence(text) {
  return (
    /[äöüÄÖÜß„“‚‘…–]/u.test(text) ||
    /\p{Lu}\p{Ll}+\s+\p{L}/u.test(text) ||
    /^\p{Lu}.*\p{L}.*[.!?…]$/su.test(text) ||
    (/\s/u.test(text) && /[.!?:]$/u.test(text))
  )
}

// A word next to inserted values, such as `${title} (done)`. Only a part
// separated from the value by a space counts. Paths, selectors and markup
// (`/ablage?vorgang=${id}`, `meta[name="${n}"]`), id lists
// (`${id}-hint ${id}-error`) and CSS or SVG (`scale(${n})`, `2rem`) stay
// allowed.
const isInsertedWord = (part) =>
  /^\s|\s$/u.test(part) &&
  !/[/?#=[\]<>"'{}]/u.test(part) &&
  /(?<![\p{L}\d-])\p{L}{3,}(?![\p{L}(-])/u.test(part)

const noLiteralText = {
  meta: {
    type: 'problem',
    schema: [],
    messages: { literalText: 'Use a translation key for text shown to users.' },
  },
  create(context) {
    function check(node, value, matches) {
      const text = value?.trim()
      if (!text || text.split(/\s+/u).every((word) => sharedWords.has(word)))
        return
      if (matches(text)) context.report({ node, messageId: 'literalText' })
    }

    return {
      JSXText(node) {
        check(node, node.value, hasLetter)
      },
      Literal(node) {
        const text = staticText(node)
        if (text === undefined) return
        if (isVisibleValue(node)) check(node, text, hasLetter)
        else if (!isTechnicalText(node)) check(node, text, isSentence)
      },
      TemplateLiteral(node) {
        const visible = isVisibleValue(node)
        if (!visible && isTechnicalText(node)) return
        const matches = visible ? hasLetter : isSentence
        for (const quasi of node.quasis) {
          const part = quasi.value.cooked
          if (!visible && node.expressions.length > 0 && isInsertedWord(part))
            check(quasi, part, () => true)
          else check(quasi, part, matches)
        }
      },
    }
  },
}

const noFixedLocale = {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      fixedLocale: 'Use formatLocale() from lib/i18n for the locale.',
    },
  },
  create(context) {
    function check(argument) {
      const locale =
        argument?.type === 'ArrayExpression' ? argument.elements[0] : argument
      const text = staticText(locale)
      if (
        text &&
        /^[a-z]{2,3}(?:-[A-Z][a-z]{3})?(?:-(?:[A-Z]{2}|\d{3}))?$/u.test(text)
      ) {
        context.report({ node: locale, messageId: 'fixedLocale' })
      }
    }

    return {
      'CallExpression, NewExpression'(node) {
        const { callee } = node
        if (callee.type !== 'MemberExpression') return
        const method = propertyName(callee.property, callee.computed)
        if (
          callee.object.type === 'Identifier' &&
          callee.object.name === 'Intl' &&
          intlFormatters.has(method)
        ) {
          check(node.arguments[0])
        } else if (
          node.type === 'CallExpression' &&
          localeMethods.has(method)
        ) {
          check(node.arguments[method === 'localeCompare' ? 1 : 0])
        }
      },
    }
  },
}

export default {
  meta: { name: 'postfuchs' },
  rules: {
    'no-literal-text': noLiteralText,
    'no-fixed-locale': noFixedLocale,
  },
}
