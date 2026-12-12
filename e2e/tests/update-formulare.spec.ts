import { testAccounts } from '../seed/konten.mjs'
import { expect, test } from '../support/fixtures'
import { signIn } from '../support/session'

test('Der Update-Wächter gibt entfernte Formulare und Suchfelder frei', async ({
  page,
}) => {
  await signIn(page, testAccounts.startseite)
  await page.evaluate(() => {
    const form = document.createElement('form')
    const field = document.createElement('input')
    form.append(field)
    const search = document.createElement('input')
    document.body.append(form, search)
    for (const input of [field, search]) {
      input.value = 'Erfundener Entwurf'
      input.dispatchEvent(new Event('input', { bubbles: true }))
    }
    Reflect.set(window, 'inputProbes', [new WeakRef(form), new WeakRef(search)])
    form.remove()
    search.remove()
  })

  await expect
    .poll(async () => {
      await page.requestGC()
      return page.evaluate(() => {
        const probes = Reflect.get(window, 'inputProbes') as WeakRef<Element>[]
        return probes.map((probe) => probe.deref() !== undefined)
      })
    })
    .toEqual([false, false])
})
