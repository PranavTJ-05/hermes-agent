const { app, BrowserWindow, clipboard, Menu } = require('electron')
const koffi = require('koffi')
const { setTimeout: delay } = require('node:timers/promises')

Menu.setApplicationMenu(null)

const user32 = koffi.load('user32.dll')
const keybd = user32.func('void keybd_event(uint8_t, uint8_t, uint32_t, uintptr_t)')
const scan = user32.func('uint32_t MapVirtualKeyW(uint32_t, uint32_t)')
const getState = user32.func('int16_t GetAsyncKeyState(int32_t)')

async function send(win, key, mode) {
  if (mode === 'renderer') {
    const modifiers = key.startsWith('^') ? ['control'] : []
    const keyCode = key.at(-1)
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers })
    if (modifiers.length === 0) win.webContents.sendInputEvent({ type: 'char', keyCode })
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers })
    await delay(150)
    return
  }
  const ctrl = key.startsWith('^')
  const vk = key.at(-1).toUpperCase().charCodeAt(0)
  const press = (key, flags) => keybd(key, scan(key, 0), flags, 0)
  win.focus()
  if (ctrl) {
    press(162, 0)
    await delay(150)
    if (!(getState(17) & 0x8000)) console.warn('Windows did not report Control held', key, win.isFocused())
  }
  press(vk, 0)
  await delay(150)
  press(vk, 2)
  if (ctrl) press(162, 2)
  await delay(150)
}

async function probe(menu) {
  const win = new BrowserWindow({
    title: 'Hermes Windows clipboard probe',
    titleBarStyle: 'hidden',
    titleBarOverlay: true,
    alwaysOnTop: true
  })
  if (menu === 'standard') win.setMenu(Menu.buildFromTemplate([{ role: 'editMenu' }]))
  if (menu === 'registered') {
    const submenu = ['undo', 'redo', 'cut', 'copy', 'paste', 'selectAll'].map(role => ({
      role, registerAccelerator: true
    }))
    win.setMenu(Menu.buildFromTemplate([{ label: 'Edit', submenu }]))
  }
  const composerUrl = process.env.HERMES_COMPOSER_PROBE_URL
  win.webContents.on('console-message', (event, details) => {
    if (details?.level === 'error') console.error(details.message)
  })
  await win.loadURL(composerUrl || 'data:text/html,<div id="editor" contenteditable></div>')
  if (composerUrl) {
    for (let iteration = 0; iteration < 90; iteration++) {
      const ready = await win.webContents.executeJavaScript(
        `Boolean(window.editor = document.querySelector('[data-slot="composer-rich-input"]'))`
      )
      if (ready) break
      await delay(1000)
    }
  }
  win.show()
  win.focus()
  await delay(250)
  const events = []
  win.webContents.on('before-input-event', (_, input) => {
    if (input.type === 'keyDown') events.push([input.key, input.control])
  })
  const js = code => win.webContents.executeJavaScript(code, true)
  async function setup(text, select = false) {
    await js('editor.focus(); editor.textContent = ' + JSON.stringify(text) +
      '; editor.dispatchEvent(new InputEvent("input", { bubbles: true })); ' + (select
      ? 'window.getSelection().selectAllChildren(editor)'
      : 'window.getSelection().collapse(editor, editor.childNodes.length)'))
  }

  await setup('select me')
  await send(win, '^a', menu)
  const selection = await js('window.getSelection().toString()')
  await setup('copy me', true)
  await clipboard.clear()
  await send(win, '^c', menu)
  const copy = await clipboard.readText()
  await setup('', false)
  await clipboard.writeText('paste me')
  await send(win, '^v', menu)
  const paste = await js('editor.textContent')
  await setup('cut me', true)
  await clipboard.clear()
  await send(win, '^x', menu)
  const cut = [await clipboard.readText(), await js('editor.textContent')]
  await setup('')
  await send(win, 'q', menu)
  const typed = await js('editor.textContent')
  await send(win, '^z', menu)
  const undo = await js('editor.textContent')
  await send(win, '^y', menu)
  const redo = await js('editor.textContent')
  console.log(JSON.stringify({ composer: Boolean(composerUrl), menu, bar: win.isMenuBarVisible(), selection, copy, paste, cut, typed, undo, redo, events }))
  win.destroy()
}

app.whenReady().then(async () => {
  for (const menu of ['none', 'standard', 'registered', 'renderer']) await probe(menu)
  app.exit(0)
}).catch(error => {
  console.error(error)
  app.exit(1)
})
app.on('window-all-closed', () => {})
