import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron } from '@playwright/test'
import { createServer } from 'vite'

const requirePath = resolve('../../../probe.cjs')
const electronPath = createRequire(requirePath)('electron')
const entry = resolve('electron/main.ts')
const baseline = readFileSync(entry, 'utf8')
const manifest = readFileSync('package.json', 'utf8')
const wrapper = 'desktop-startup-entry.cjs'
const hook = 'function registerChatWindow(window: BrowserWindow) {'
const experimentalMenu = [
  hook,
  '  if (IS_WINDOWS) {',
  "    window.setMenu(Menu.buildFromTemplate([{ label: 'Edit', submenu: [",
  "      { role: 'undo' }, { role: 'redo' }, { role: 'cut', registerAccelerator: true },",
  "      { role: 'copy', registerAccelerator: true }, { role: 'paste', registerAccelerator: true }, { role: 'selectAll' }",
  '    ] }]))',
  '  }',
].join('\n')
assert.equal(baseline.split(hook).length, 2)

const ui = await createServer({ server: { host: '127.0.0.1', port: 5179, strictPort: true } })
await ui.listen()

try {
  writeFileSync(wrapper, `
    const { BrowserWindow } = require('electron')
    const setMenu = BrowserWindow.prototype.setMenu
    BrowserWindow.prototype.setMenu = function (menu) {
      const result = setMenu.call(this, menu)
      this[Symbol.for('hermes.probe.windowEditMenu')] = menu
      return result
    }
    import('./dist/electron-main.mjs').catch(error => {
      console.error(error)
      process.exit(1)
    })
  `)
  writeFileSync('package.json', JSON.stringify({ ...JSON.parse(manifest), main: wrapper }))
  for (const mode of ['baseline', 'patched']) {
    if (mode === 'patched') writeFileSync(entry, baseline.replace(hook, experimentalMenu))
    execFileSync(process.execPath, ['scripts/bundle-electron-main.mjs', '--dev'], { stdio: 'inherit' })
    const sandbox = mkdtempSync(join(tmpdir(), 'hermes-edit-probe-'))
    const app = await _electron.launch({
      executablePath: electronPath,
      args: [process.cwd(), '--disable-gpu', '--no-sandbox'],
      cwd: process.cwd(),
      env: {
        ...process.env,
        HERMES_HOME: join(sandbox, 'home'),
        HERMES_RUNTIME_DIR: join(sandbox, 'runtime'),
        HERMES_DESKTOP_USER_DATA_DIR: join(sandbox, 'user-data'),
        HERMES_DESKTOP_DEV_SERVER: 'http://127.0.0.1:5179/composer.html',
        HERMES_DESKTOP_HERMES_ROOT: resolve('../..'),
        HERMES_DESKTOP_BOOT_FAKE: '1',
        HERMES_DESKTOP_IGNORE_EXISTING: '1',
        HERMES_DESKTOP_ISOLATED_BACKEND: '1',
        HERMES_DESKTOP_SKIP_PROTOCOL_REGISTRATION: '1',
        HERMES_DESKTOP_SKIP_QUIT_CONFIRM: '1',
        TEST_WORKER_INDEX: '0',
      },
      timeout: 45000,
    })
    app.process().stdout?.on('data', chunk => process.stdout.write(chunk))
    app.process().stderr?.on('data', chunk => process.stderr.write(chunk))
    try {
      const page = await app.firstWindow({ timeout: 45000 })
      const editor = page.locator('[data-slot="composer-rich-input"]')
      await editor.waitFor({ timeout: 90000 })
      const info = await app.evaluate(({ BrowserWindow, Menu }, path) => {
        const win = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().includes('/composer.html'))
        if (!win) throw new Error('Missing chat window')
        win.show()
        win.focus()
        globalThis.probeWindow = win
        const koffi = process.getBuiltinModule('node:module').createRequire(path)('koffi')
        const user32 = koffi.load('user32.dll')
        globalThis.probeKeyboard = {
          key: user32.func('void keybd_event(uint8_t, uint8_t, uint32_t, uintptr_t)'),
          scan: user32.func('uint32_t MapVirtualKeyW(uint32_t, uint32_t)'),
        }
        globalThis.probeEvents = []
        win.webContents.on('before-input-event', (_, input) => {
          if (input.type === 'keyDown' && input.key !== 'Control' && input.control) {
            globalThis.probeEvents.push(input.key)
          }
        })
        return { applicationMenu: Menu.getApplicationMenu()?.items.map(item => item.label) ?? null,
          windowMenu: win[Symbol.for('hermes.probe.windowEditMenu')]?.items.map(item => item.label) ?? null, menuBarVisible: win.isMenuBarVisible() }
      }, requirePath)
      assert.equal(info.menuBarVisible, false)
      assert.deepEqual(info.windowMenu, mode === 'patched' ? ['Edit'] : null)
      await editor.focus()
      await page.evaluate(() => window.focus())
      const send = key => app.evaluate(async (_electron, key) => {
        const { key: native, scan } = globalThis.probeKeyboard
        const press = (vk, flags) => native(vk, scan(vk, 0), flags, 0)
        const delay = () => new Promise(resolve => setTimeout(resolve, 150))
        const vk = key.at(-1).toUpperCase().charCodeAt(0)
        const ctrl = key.startsWith('^')
        if (ctrl) { press(162, 0); await delay() }
        press(vk, 0)
        await delay()
        press(vk, 2)
        if (ctrl) press(162, 2)
        await delay()
      }, key)
      await send('q')
      assert.equal(await editor.textContent(), 'q')
      await send('^a')
      const selectAll = await page.evaluate(() => getSelection().toString())
      await app.evaluate(({ clipboard }) => clipboard.clear())
      await send('^c')
      const copy = await app.evaluate(({ clipboard }) => clipboard.readText())
      await send('^x')
      const cut = await editor.textContent()
      await send('^v')
      const paste = await editor.textContent()
      await send('^z')
      const undo = await editor.textContent()
      await send('^y')
      const redo = await editor.textContent()
      const chords = await app.evaluate(() => globalThis.probeEvents)
      const actual = { selectAll, copy, cut, paste, undo, redo, chords }
      console.log(JSON.stringify({ mode, ...info, ...actual }))
      assert.deepEqual(actual, { selectAll: 'q', copy: 'q', cut: '', paste: 'q', undo: '', redo: 'q',
        chords: ['a', 'c', 'x', 'v', 'z', 'y'] })
    } finally {
      await app.close()
    }
  }
} finally {
  writeFileSync(entry, baseline)
  writeFileSync('package.json', manifest)
  unlinkSync(wrapper)
  await ui.close()
}
