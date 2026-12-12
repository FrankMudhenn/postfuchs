import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { expect, it } from 'vitest'

// <Trans> builds the sentence as markup (escapeValue is off). react-i18next
// 18 escapes `values` before parsing, but PostFuchs does not rely on that:
// text from letters, senders, recipients, titles, notes, file names, user
// input or a server answer goes in as a component child, never through
// `values`. Each entry below pins the exact expression and was checked to
// hold only formatted dates or amounts, numbers, or text from fixed tables
// and fixed translation keys. A new or changed entry needs the same check.
const allowedValues = [
  'components/crossed-reminder-notice.tsx crossedReminder.details amount = formatLetterAmount(hint.amountCents, hint.currency)',
  "components/crossed-reminder-notice.tsx crossedReminder.details reminder = hint.letterDate ? t('crossedReminder.reminderOn', { date: formatDate(hint.letterDate), }) : t('crossedReminder.reminder')",
  'components/deferral-notice.tsx deferralNotice.newLetter arrived = formatReceived(newLetter.arrivedAt)',
  // formatDate of the deferral day
  'components/deferral-notice.tsx deferralNotice.newLetter date = date',
  'components/letter-date.tsx date.arrived date = letterDate !== null ? formatDate(letterDate) : formatReceived(receivedAt)',
  'components/photo-upload.tsx upload.targets.${option.key}.description label = t(`upload.targets.${option.key}.label`)',
  'components/settle-dialog.tsx settleDialog.earlierPayment amount = formatAmount(ref.paidCents, ref.currency)',
  'components/settle-dialog.tsx settleDialog.earlierPayment status = settlementText(ref)',
  'components/settle-dialog.tsx settleDialog.possibleTransfer hint = transferHintText(transfer)',
  'components/settle-dialog.tsx settleDialog.summary amount = formatTotals(sumPayable(request.payments))',
  'components/transfer-details.tsx transferDetails.amounts assigned = formatAmount(assignedCents, currency)',
  // literal ', ' or ' · '
  'components/transfer-details.tsx transferDetails.amounts separator = separator',
  'components/transfer-details.tsx transferDetails.amounts transferred = formatAmount(amountCents, currency)',
  // formatAmount result
  'components/transfer-details.tsx transferDetails.partWithLink amount = amount',
  'pages/calendar.tsx status.lastTransfer date = formatDateTime(status.lastSuccessAt)',
  'pages/letter.tsx page.titleWithSender type = documentTypeLabel(letter.docType)',
  'pages/payment.tsx paymentPage.duplicatePayment amount = formatAmount(duplicate.paidCents, duplicate.currency)',
  'pages/payment.tsx paymentPage.duplicatePayment settlement = settlementText(duplicate)',
  'pages/payment.tsx paymentPage.relatedPayment amount = formatAmount(related.paidCents, related.currency)',
  'pages/payment.tsx paymentPage.relatedPayment settlement = settlementText(related)',
  'pages/payment.tsx paymentPage.reopenedAfter amount = formatAmount( reopenedAfter.paidCents, reopenedAfter.currency, )',
  'pages/payment.tsx paymentPage.reopenedAfter settlement = settlementText(reopenedAfter)',
  'pages/payments.tsx overview.rows.earlierPayment amount = formatAmount( candidate.paidCents, candidate.currency, )',
  'pages/payments.tsx overview.rows.earlierPayment settlement = settlementText(candidate)',
  'pages/payments.tsx overview.rows.possibleTransfer hint = transferHintText(transfer)',
  'pages/payments.tsx overview.rows.similarPayment settlement = settlementText(paidBefore)',
  'pages/payments.tsx overview.rows.suggestedRemainder amount = money(item.amountCents)',
  'pages/payments.tsx overview.rows.suggestedRemainder paid = paidInCaseText(paid, item.currency)',
  'pages/payments.tsx overview.rows.suggestedRemainder remainder = money(suggestion)',
  // providerNames[provider], fixed table
  'pages/settings.tsx key.hint name = name',
  'pages/settings.tsx model.hint display = t(`model.exampleDisplay.${provider}`)',
  // modelNameExamples, fixed table
  'pages/settings.tsx model.hint id = example.id',
  // providerNames[provider], fixed table
  'pages/settings.tsx model.hint name = name',
  'pages/settings.tsx settings.evaluation.destination name = providerNames[settings.data.activeProvider]',
]

const root = fileURLToPath(new URL('../', import.meta.url))
const source = join(root, 'apps/web/src')

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) return sourceFiles(path)
    return entry.name.endsWith('.tsx') && !entry.name.includes('.test.')
      ? [path]
      : []
  })
}

function attribute(
  element: ts.JsxOpeningLikeElement,
  name: string,
): ts.JsxAttribute | undefined {
  return element.attributes.properties.find(
    (property): property is ts.JsxAttribute =>
      ts.isJsxAttribute(property) && property.name.getText() === name,
  )
}

function keyText(element: ts.JsxOpeningLikeElement): string {
  const initializer = attribute(element, 'i18nKey')?.initializer
  if (!initializer) return '?'
  if (ts.isStringLiteral(initializer)) return initializer.text
  if (ts.isJsxExpression(initializer) && initializer.expression) {
    const expression = initializer.expression
    if (ts.isNoSubstitutionTemplateLiteral(expression)) return expression.text
    return expression.getText().replace(/^`|`$/gu, '')
  }
  return initializer.getText()
}

/** Every value name passed to <Trans>, as "file key name". */
function transValues(): string[] {
  const found: string[] = []
  for (const path of sourceFiles(source)) {
    const file = ts.createSourceFile(
      path,
      readFileSync(path, 'utf8'),
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TSX,
    )
    const visit = (node: ts.Node) => {
      if (
        ts.isImportDeclaration(node) &&
        ts.isStringLiteral(node.moduleSpecifier) &&
        node.moduleSpecifier.text === 'react-i18next'
      ) {
        const bindings = node.importClause?.namedBindings
        if (
          node.importClause?.name ||
          (bindings && !ts.isNamedImports(bindings))
        )
          found.push(`${relative(source, path)} <import: ${node.getText()}>`)
        if (bindings && ts.isNamedImports(bindings))
          for (const element of bindings.elements)
            if (
              element.propertyName?.getText() === 'Trans' &&
              element.name.getText() !== 'Trans'
            )
              found.push(
                `${relative(source, path)} <import: ${element.getText()}>`,
              )
      }
      if (
        (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
        node.tagName.getText() === 'Trans'
      ) {
        const where = `${relative(source, path)} ${keyText(node)}`
        for (const property of node.attributes.properties) {
          if (ts.isJsxSpreadAttribute(property))
            found.push(`${where} <spread: ${property.getText()}>`)
          else if (property.name.getText() === 'tOptions')
            found.push(`${where} <tOptions>`)
        }
        const values = attribute(node, 'values')?.initializer
        const expression =
          values && ts.isJsxExpression(values) ? values.expression : undefined
        if (values && !(expression && ts.isObjectLiteralExpression(expression)))
          found.push(
            `${relative(source, path)} ${keyText(node)} <not a literal>`,
          )
        if (expression && ts.isObjectLiteralExpression(expression)) {
          for (const property of expression.properties) {
            const name =
              property.name && !ts.isComputedPropertyName(property.name)
                ? property.name.getText()
                : `<${property.getText()}>`
            const value = ts.isPropertyAssignment(property)
              ? property.initializer.getText()
              : property.getText()
            found.push(`${where} ${name} = ${value.replace(/\s+/gu, ' ')}`)
          }
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(file)
  }
  return found.sort()
}

it('passes only checked values through <Trans>, never free text', () => {
  expect(transValues()).toEqual([...allowedValues].sort())
})
